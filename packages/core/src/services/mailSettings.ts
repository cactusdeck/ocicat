import {
	ClearSmtpSettingsInput,
	type Locale,
	PulsoError,
	SaveSmtpSettingsInput,
	SMTP_SECURITIES,
	type SmtpSecurity,
	type SmtpSettingsDTO,
	type SmtpTestResult,
	textIn,
	type UpdateSmtpSettingsInput,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { instanceSettings, users } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { appNameOf } from "../extensions";
import { assertCan } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { mailLocale, mailReady, scrubMailError } from "./mail";
import {
	loadMailBrand,
	type MailBlock,
	renderBrandedMail,
} from "./mailTemplates";
import { parseInput } from "./validate";

/**
 * The installation's SMTP server, saved from the admin screen in the
 * `instance_settings` row `smtp` (JSON; the password encrypted with
 * `ctx.secrets`). `PULSO_SMTP_URL` in the environment wins over it: then the
 * screen only shows it (`ctx.mailEnv`) and saving is refused. The server's
 * mailer reads the row on every send, so a change applies without a restart.
 */

const SETTING_KEY = "smtp";

export type StoredSmtp = {
	host: string;
	port: number;
	security: SmtpSecurity;
	username: string | null;
	/** Encrypted with `ctx.secrets`; `null` = no password. */
	password: string | null;
	fromAddress: string;
	fromName: string | null;
};

const isText = (v: unknown): v is string => typeof v === "string";
const isTextOrNull = (v: unknown): v is string | null =>
	v === null || typeof v === "string";

function readStored(value: unknown): StoredSmtp | null {
	if (typeof value !== "object" || value === null) return null;
	const v = value as Record<string, unknown>;
	const security = SMTP_SECURITIES.find((s) => s === v.security);
	if (
		!isText(v.host) ||
		typeof v.port !== "number" ||
		!Number.isInteger(v.port) ||
		security === undefined ||
		!isTextOrNull(v.username) ||
		!isTextOrNull(v.password) ||
		!isText(v.fromAddress) ||
		!isTextOrNull(v.fromName)
	)
		return null;
	return {
		host: v.host,
		port: v.port,
		security,
		username: v.username,
		password: v.password,
		fromAddress: v.fromAddress,
		fromName: v.fromName,
	};
}

/**
 * The saved configuration and its version (the stored text itself: any save
 * changes it, since every encryption of the password differs), or `null` when
 * there is none or it is unreadable. For the server's mailer, which decrypts
 * `settings.password` itself; never hand it to a client.
 */
export async function storedSmtpSettings(
	db: DbOrTx,
): Promise<{ version: string; settings: StoredSmtp } | null> {
	const [row] = await db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, SETTING_KEY))
		.limit(1);
	if (!row) return null;
	let settings: StoredSmtp | null = null;
	try {
		settings = readStored(JSON.parse(row.value));
	} catch {
		// unreadable: treated as no configuration
	}
	return settings ? { version: row.value, settings } : null;
}

const NONE: SmtpSettingsDTO = {
	source: "none",
	host: null,
	port: null,
	security: null,
	username: null,
	hasPassword: false,
	fromAddress: null,
	fromName: null,
};

function toDTO(ctx: Ctx, stored: StoredSmtp | null): SmtpSettingsDTO {
	if (ctx.mailEnv) return { source: "env", ...ctx.mailEnv };
	if (!stored) return NONE;
	const { password, ...rest } = stored;
	return { source: "settings", ...rest, hasPassword: password !== null };
}

const instance = { type: "instance" } as const;

/** The configuration in force, as the admin screen shows it (administrators of the installation). */
export async function getSmtpSettings(
	ctx: Ctx,
	actor: Actor,
): Promise<SmtpSettingsDTO> {
	await assertCan(ctx, actor, "instance.manage", instance);
	return toDTO(ctx, (await storedSmtpSettings(ctx.db))?.settings ?? null);
}

const setByEnvironment = () =>
	new PulsoError("conflict", {
		es: "El correo lo configura el entorno (PULSO_SMTP_URL): cámbialo allí.",
		en: "Email is configured by the environment (PULSO_SMTP_URL): change it there.",
	});

const isClear = (input: unknown): boolean =>
	typeof input === "object" &&
	input !== null &&
	(input as { clear?: unknown }).clear !== undefined;

/**
 * Saves (or with `{ clear: true }` removes) the SMTP configuration
 * (administrators of the installation). Without `password` the saved one is
 * kept; `null` removes it. Refused with `conflict` while the environment sets it.
 */
export async function updateSmtpSettings(
	ctx: Ctx,
	actor: Actor,
	input: UpdateSmtpSettingsInput,
): Promise<SmtpSettingsDTO> {
	await assertCan(ctx, actor, "instance.manage", instance);
	if (ctx.mailEnv) throw setByEnvironment();
	const data = isClear(input)
		? parseInput(ClearSmtpSettingsInput, input)
		: parseInput(SaveSmtpSettingsInput, input);
	// Encrypted before the transaction: no crypto inside it.
	const newPassword =
		"clear" in data || typeof data.password !== "string"
			? null
			: await ctx.secrets.encrypt(data.password);

	const stored = await runTx(ctx, async (tx) => {
		await assertCan(ctx, actor, "instance.manage", instance, tx);
		if ("clear" in data) {
			await tx
				.delete(instanceSettings)
				.where(eq(instanceSettings.key, SETTING_KEY));
			await recordAdminEvent(ctx, tx, actor, {
				kind: "mail.changed",
				workspaceId: null,
				projectId: null,
				targetId: null,
				data: { configured: false },
			});
			return null;
		}
		const previous = await storedSmtpSettings(tx);
		const next: StoredSmtp = {
			host: data.host,
			port: data.port,
			security: data.security,
			username: data.username ?? null,
			password:
				data.password === undefined
					? (previous?.settings.password ?? null)
					: newPassword,
			fromAddress: data.fromAddress,
			fromName: data.fromName ?? null,
		};
		const value = JSON.stringify(next);
		await tx
			.insert(instanceSettings)
			.values({ key: SETTING_KEY, value })
			.onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
		// Never the password nor the user name it goes with.
		await recordAdminEvent(ctx, tx, actor, {
			kind: "mail.changed",
			workspaceId: null,
			projectId: null,
			targetId: null,
			data: {
				configured: true,
				host: next.host,
				port: next.port,
				security: next.security,
				fromAddress: next.fromAddress,
			},
		});
		return next;
	});
	return toDTO(ctx, stored);
}

/** A test mail that never answers counts as failed after this. */
const TEST_TIMEOUT_MS = 10_000;

// Timers exist in every runtime core targets; core has neither DOM nor Node types.
declare function setTimeout(fn: () => void, ms: number): unknown;
declare function clearTimeout(handle: unknown): void;

const TEST_WORDS = {
	es: {
		subject: (app: string) => `Correo de prueba de ${app}`,
		heading: "El correo funciona",
		body: (name: string) =>
			`Si lees esto, ${name} puede enviar correos: invitaciones, avisos y enlaces para cambiar la contraseña.`,
		noMail: "No hay ningún servidor de correo configurado.",
		noAddress: "Tu cuenta no tiene dirección de correo.",
		timeout: "El servidor de correo no respondió en 10 segundos.",
		failed: "No se pudo enviar el correo de prueba.",
	},
	en: {
		subject: (app: string) => `${app} test email`,
		heading: "Email works",
		body: (name: string) =>
			`If you are reading this, ${name} can send email: invitations, notices and password reset links.`,
		noMail: "No mail server is configured.",
		noAddress: "Your account has no email address.",
		timeout: "The mail server did not answer within 10 seconds.",
		failed: "The test email could not be sent.",
	},
} satisfies Record<Locale, unknown>;

/**
 * Sends a test mail to the admin's own address with the configuration in
 * force (saved or from the environment) and says how it went. A failure is
 * an answer, not an error: its text is short and carries no credentials.
 */
export async function sendTestMail(
	ctx: Ctx,
	actor: Actor,
): Promise<SmtpTestResult> {
	await assertCan(ctx, actor, "instance.manage", instance);
	const [me] =
		actor.kind === "user"
			? await ctx.db
					.select({ email: users.email, locale: users.locale })
					.from(users)
					.where(eq(users.id, actor.userId))
					.limit(1)
			: [];
	const locale = mailLocale(me?.locale);
	const words = TEST_WORDS[locale];
	if (!(await mailReady(ctx)) || !ctx.mailer)
		return { ok: false, error: words.noMail };
	if (!me?.email) return { ok: false, error: words.noAddress };

	const brand = await loadMailBrand(ctx, locale);
	const body: MailBlock[] = [
		{ kind: "heading", text: words.heading },
		{ kind: "paragraph", text: words.body(brand.instanceName) },
	];
	const mail = await renderBrandedMail(
		ctx,
		"test",
		brand,
		locale,
		body,
		{},
		{},
	);
	let timer: unknown;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(words.timeout)), TEST_TIMEOUT_MS);
	});
	try {
		await Promise.race([
			ctx.mailer.send({
				to: me.email,
				subject: words.subject(appNameOf(ctx)),
				...mail,
			}),
			late,
		]);
		return { ok: true };
	} catch (e) {
		// The mailer's own refusals come in both languages; an SMTP error as it is.
		const message =
			e instanceof PulsoError
				? textIn(e.text, locale)
				: e instanceof Error
					? e.message
					: String(e);
		return { ok: false, error: scrubMailError(message) || words.failed };
	} finally {
		clearTimeout(timer);
	}
}
