import nodemailer, { type Transporter } from 'nodemailer';
import { t as translate } from '$lib/i18n';
import { errors } from './errors';
import { invalidateMailTransportCache, mailTransportGeneration } from './mail-cache';
import { loadMailLayoutOptions, type MailAttachment, renderMailLayout } from './mail-layout';
import { getSettings } from './settings/service';

export interface MailMessage {
	to: string;
	subject: string;
	text: string;
	/** HTML-Fragment (Inhalt); ohne Angabe wird es aus `text` erzeugt */
	html?: string;
	/** `false`: ohne Layout senden (Standard: Layout aus den Einstellungen) */
	layout?: boolean;
	/** Dateianhänge (z. B. Rechnung als PDF) */
	files?: { filename: string; contentType: string; content: Buffer }[];
	/**
	 * Abweichende Absenderadresse (Standard: `core.smtp.from`). Nur für Module, die den Absender vorher
	 * geprüft haben (z. B. `messages`); der SMTP-Server muss das Senden als diese Adresse erlauben.
	 */
	from?: string;
	/** Anzeigename zur Absenderadresse (ohne Zeilenumbrüche/Anführungszeichen) */
	fromName?: string;
	/** Adresse für Antworten */
	replyTo?: string;
	/**
	 * Zusätzliche Kopfzeilen (z. B. `List-Unsubscribe`); nur vom Core gesetzt (`core.mail.sendMessage`),
	 * Werte ohne Zeilenumbrüche.
	 */
	headers?: Record<string, string>;
	/**
	 * Vorgegebene `Message-ID` (`<id@domain>`, z. B. damit ein Modul Antworten zuordnen kann); ohne Angabe
	 * erzeugt der Core eine mit der Domain des Absenders.
	 */
	messageId?: string;
	/**
	 * Eigener SMTP-Server (z. B. Postfach eines Moduls) statt `core.smtp.*`; `from` ist dann Pflicht.
	 * Gleiche TLS-Regeln wie der Standard (`smtpTransportOptions`).
	 */
	smtp?: SmtpServer;
}

/** Zugangsdaten eines eigenen SMTP-Servers (`MailMessage.smtp`) */
export interface SmtpServer {
	host: string;
	port: number;
	secure: boolean;
	user?: string;
	password?: string;
}

/** Gültige `Message-ID` (`<lokal@domain>`, ohne Leer-/Steuerzeichen) */
export const MESSAGE_ID_RE = /^<[^\s<>@]{1,200}@[^\s<>@]{1,200}>$/;

export interface MailTransport {
	sendMail(msg: {
		from: string;
		to: string;
		subject: string;
		text: string;
		html?: string;
		replyTo?: string;
		/** `Message-ID` mit der Domain des Absenders (statt des SMTP-Hosts) */
		messageId?: string;
		headers?: Record<string, string>;
		attachments?: (MailAttachment | { filename: string; content: Buffer; contentType: string })[];
	}): Promise<unknown>;
}

let testTransport: MailTransport | undefined;
/** Für Tests: ersetzt SMTP durch einen Testadapter. */
export function setMailTransportForTests(t: MailTransport | undefined): void {
	testTransport = t;
}

/**
 * Zeitgrenzen für SMTP (#24): Verbindungsaufbau, Begrüßung und Funkstille je Verbindung sowie eine
 * Obergrenze je Mail, damit ein hängender Mailserver keinen Request (z. B. öffentliche Anmeldung)
 * länger als ~25 s blockiert.
 */
export const SMTP_TIMEOUTS = {
	connectionTimeout: 10_000,
	greetingTimeout: 10_000,
	socketTimeout: 20_000,
	sendTimeout: 25_000
} as const;
let timeoutOverride: Partial<Record<keyof typeof SMTP_TIMEOUTS, number>> = {};
/** Für Tests: kürzere Zeitgrenzen (leeres Objekt = Standard). Verwirft den Transport-Cache. */
export function setSmtpTimeoutsForTests(t: Partial<Record<keyof typeof SMTP_TIMEOUTS, number>>) {
	timeoutOverride = t;
	invalidateMailTransportCache();
}
const timeouts = () => ({ ...SMTP_TIMEOUTS, ...timeoutOverride });

const SMTP_KEYS = [
	'core.smtp.host',
	'core.smtp.port',
	'core.smtp.secure',
	'core.smtp.user',
	'core.smtp.password',
	'core.smtp.from'
] as const;

/**
 * Einstellungen und Transport werden zwischengespeichert (#24): Speichern über `setSettings`
 * invalidiert sofort (`invalidateMailTransportCache`), direkte DB-Änderungen (Wiederherstellung,
 * Zurücksetzen) wirken spätestens nach der TTL. Der Transport ist gepoolt (`pool: true`) und
 * wird nur neu aufgebaut, wenn sich die Verbindungsdaten ändern.
 */
const SETTINGS_TTL_MS = 10_000;
let settingsCache:
	| { at: number; generation: number; promise: Promise<Record<string, unknown>> }
	| undefined;
let transportCache: { key: string; t: Transporter } | undefined;

async function smtpSettings(): Promise<Record<string, unknown>> {
	const generation = mailTransportGeneration();
	if (
		settingsCache &&
		settingsCache.generation === generation &&
		Date.now() - settingsCache.at < SETTINGS_TTL_MS
	) {
		return settingsCache.promise;
	}
	const promise = getSettings([...SMTP_KEYS]);
	settingsCache = { at: Date.now(), generation, promise };
	promise.catch(() => {
		if (settingsCache?.promise === promise) settingsCache = undefined;
	});
	return promise;
}

function closeTransport(): void {
	const old = transportCache;
	transportCache = undefined;
	try {
		old?.t.close();
	} catch {
		// Schließen ist best effort
	}
}

function pooledTransport(s: Record<string, unknown>): Transporter {
	const options = { ...smtpTransportOptions(s), ...poolOptions() };
	const key = JSON.stringify([mailTransportGeneration(), options]);
	if (transportCache?.key === key) return transportCache.t;
	closeTransport();
	const t = nodemailer.createTransport(options);
	transportCache = { key, t };
	return t;
}

function poolOptions() {
	const { connectionTimeout, greetingTimeout, socketTimeout } = timeouts();
	return {
		pool: true as const,
		maxConnections: 3,
		maxMessages: 100,
		connectionTimeout,
		greetingTimeout,
		socketTimeout
	};
}

async function transport(
	own?: SmtpServer
): Promise<{ t: MailTransport; from: string; pooled: boolean }> {
	if (own) {
		if (own.user && !own.password)
			throw errors.unavailable(translate('mail.errors.smtpNoPassword'));
		if (testTransport) return { t: testTransport, from: '', pooled: false };
		if (!own.host) throw errors.unavailable(translate('mail.errors.smtpNotConfigured'));
		const { connectionTimeout, greetingTimeout, socketTimeout } = timeouts();
		// shortcut: kein Pool je Fremd-Server, neue Verbindung je Mail; bei großen Verteilern Pool-Cache je Schlüssel nachrüsten
		const t = nodemailer.createTransport({
			...smtpTransportOptions({
				'core.smtp.host': own.host,
				'core.smtp.port': own.port,
				'core.smtp.secure': own.secure,
				'core.smtp.user': own.user ?? '',
				'core.smtp.password': own.password ?? ''
			}),
			connectionTimeout,
			greetingTimeout,
			socketTimeout
		});
		return { t, from: '', pooled: false };
	}
	const s = await smtpSettings();
	const from = String(s['core.smtp.from'] || '');
	// Benutzer ohne Passwort: z. B. nach Host-Wechsel verworfen (#15) – nicht ohne Anmeldung versuchen
	if (s['core.smtp.user'] && !s['core.smtp.password']) {
		throw errors.unavailable(translate('mail.errors.smtpNoPassword'));
	}
	if (testTransport)
		return { t: testTransport, from: from || 'test@example.invalid', pooled: false };
	const host = String(s['core.smtp.host'] || '');
	if (!host || !from) throw errors.unavailable(translate('mail.errors.smtpNotConfigured'));
	return { t: pooledTransport(s), from, pooled: true };
}

/** Fehlercodes von nodemailer, nach denen der Pool neu aufgebaut wird (nicht bei abgelehnten Empfängern) */
const CONNECTION_ERRORS = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'EAUTH', 'ETLS']);

/** Versand mit Obergrenze; bei Zeitüberschreitung wird der (evtl. hängende) Pool verworfen. */
async function deliver(
	t: MailTransport,
	pooled: boolean,
	msg: Parameters<MailTransport['sendMail']>[0]
): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			if (pooled) closeTransport();
			reject(errors.unavailable(translate('mail.errors.timeout')));
		}, timeouts().sendTimeout);
	});
	try {
		await Promise.race([t.sendMail(msg), limit]);
	} catch (e) {
		// Verbindungsfehler: Pool neu aufbauen, damit die nächste Mail frisch verbindet
		if (pooled && CONNECTION_ERRORS.has(String((e as { code?: unknown })?.code))) closeTransport();
		throw e;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Nodemailer-Optionen aus den SMTP-Einstellungen. Port 465 heißt immer TLS direkt (`secure`); mit
 * Anmeldung ist TLS Pflicht (`requireTLS` → STARTTLS, sonst Abbruch), damit Zugangsdaten nie im
 * Klartext übertragen werden. Ohne Anmeldung (z. B. lokales Relay) bleibt STARTTLS optional.
 */
export function smtpTransportOptions(s: Record<string, unknown>) {
	const port = Number(s['core.smtp.port']);
	const user = String(s['core.smtp.user'] || '');
	const secure = Boolean(s['core.smtp.secure']) || port === 465;
	return {
		host: String(s['core.smtp.host'] || ''),
		port,
		secure,
		requireTLS: !secure && !!user,
		auth: user ? { user, pass: String(s['core.smtp.password'] || '') } : undefined
	};
}

export { invalidateMailTransportCache } from './mail-cache';

/** Laufende `sendMail`-Aufrufe (auch „fire and forget“), für `mailIdleForTests` */
const pendingSends = new Set<Promise<unknown>>();

/**
 * Für Tests (#75): wartet, bis alle laufenden `sendMail`-Aufrufe abgeschlossen sind – statt einer
 * festen Wartezeit nach Vorgängen, die Mails ohne `await` verschicken. Fehler werden ignoriert.
 */
export async function mailIdleForTests(): Promise<void> {
	while (pendingSends.size > 0) await Promise.allSettled([...pendingSends]);
}

/** Sendet eine Mail; liefert die verwendete `Message-ID` (falls der Core sie gesetzt hat). */
export function sendMail(msg: MailMessage): Promise<string | undefined> {
	const p = sendMailNow(msg);
	pendingSends.add(p);
	p.then(
		() => pendingSends.delete(p),
		() => pendingSends.delete(p)
	);
	return p;
}

/**
 * HTML einer Mail, wie sie beim Versand aussähe (Layout mit den gespeicherten Einstellungen,
 * Bilder als `data:`-URLs statt CID) – für Vorschauen, ohne etwas zu senden.
 */
export async function previewMailHtml(msg: {
	text: string;
	html: string;
	layout?: boolean;
}): Promise<string> {
	const options = await loadMailLayoutOptions();
	if (msg.layout === false || !options.enabled) return msg.html;
	return renderMailLayout({ text: msg.text, html: msg.html }, options, 'data').html;
}

const SENDER_ADDRESS = /^[^\s@,;<>()"\x5c]+@[^\s@,;<>()"\x5c]+\.[^\s@,;<>()"\x5c]+$/;

/** Absender-Kopfzeile `"Name" <adresse>`; ungültige Adressen/Namen mit Steuerzeichen werden abgewiesen (Header-Injection). */
export function formatSender(address: string, name?: string): string {
	if (address.length > 254 || !SENDER_ADDRESS.test(address)) {
		throw errors.badRequest(translate('mail.errors.invalidSender'));
	}
	const clean = (name ?? '')
		// Steuerzeichen (Zeilenumbrüche!) und Anführungszeichen/Klammern entfernen
		// biome-ignore lint/suspicious/noControlCharactersInRegex: Steuerzeichen werden bewusst entfernt
		.replace(/[\u0000-\u001f\u007f"<>\x5c]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 100);
	return clean ? `"${clean}" <${address}>` : address;
}

/** Kennzeichnung eigener Mails dieser App (Schleifenschutz beim Postfach-Abruf, `Auto-Submitted`) */
export const OWN_MAIL_HEADER = 'X-Atrium';
/** Früherer Name der Kopfzeile (bis Kalypzo Atrium Phase N); Postfach-Abruf erkennt beide */
export const LEGACY_OWN_MAIL_HEADER = 'X-EP-Intern';

/** Alte Kopfzeile `X-EP-Intern` (von Aufrufern noch gesetzt) unter dem neuen Namen `X-Atrium` senden */
function ownHeaders(
	headers: Record<string, string> | undefined
): Record<string, string> | undefined {
	if (!headers || !(LEGACY_OWN_MAIL_HEADER in headers)) return headers;
	const { [LEGACY_OWN_MAIL_HEADER]: value, ...rest } = headers;
	return { ...rest, [OWN_MAIL_HEADER]: rest[OWN_MAIL_HEADER] ?? value! };
}

async function sendMailNow(msg: MailMessage): Promise<string | undefined> {
	if (msg.smtp && !msg.from) throw errors.badRequest(translate('mail.errors.invalidSender'));
	const { t, from: defaultFrom, pooled } = await transport(msg.smtp);
	const {
		smtp: _smtp,
		layout,
		files = [],
		from: fromAddress,
		fromName,
		replyTo,
		headers,
		messageId: givenId,
		...mail
	} = msg;
	void _smtp;
	if (givenId !== undefined && !MESSAGE_ID_RE.test(givenId)) {
		throw errors.badRequest(translate('mail.errors.invalidMessageId'));
	}
	const from = fromAddress ? formatSender(fromAddress, fromName) : defaultFrom;
	if (replyTo !== undefined && (replyTo.length > 254 || !SENDER_ADDRESS.test(replyTo))) {
		throw errors.badRequest(translate('mail.errors.invalidReplyTo'));
	}
	const reply = replyTo ? { replyTo } : {};
	// Message-ID mit der Domain der Absenderadresse (passt zu SPF/DKIM, weniger Spam-Punkte)
	const domain = fromAddress?.split('@')[1];
	const messageId = givenId ?? (domain ? `<${crypto.randomUUID()}@${domain}>` : undefined);
	const own = ownHeaders(headers);
	const extra = {
		...(messageId ? { messageId } : {}),
		...(own && Object.keys(own).length ? { headers: own } : {})
	};
	const options = await loadMailLayoutOptions();
	if (layout === false || !options.enabled) {
		await deliver(t, pooled, {
			from,
			...mail,
			...reply,
			...extra,
			...(files.length ? { attachments: files } : {})
		});
		return messageId;
	}
	const rendered = renderMailLayout(mail, options);
	await deliver(t, pooled, {
		from,
		to: mail.to,
		subject: mail.subject,
		...reply,
		...extra,
		...rendered,
		attachments: [...rendered.attachments, ...files]
	});
	return messageId;
}
