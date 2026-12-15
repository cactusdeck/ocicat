import { BASE_TOKENS, type BaseTokens, type Locale } from "@ocicat/shared";
import type { Ctx } from "../ctx";
import { getInstanceTheme } from "./appearance";
import { escapeHtml } from "./mail";

/**
 * Every mail Ocicat sends, in one layout: the installation's logo (or name) on
 * top, the body, and a footer with the unsubscribe link when there is one and
 * the "Sent with Ocicat" line, which only an extension's brand changes
 * (removing it is not part of Community); that brand may also replace a whole
 * mail (`renderBrandedMail`).
 * Plain HTML with inline styles (mail clients drop stylesheets) next to a
 * plain-text version that says the same. Everything given is text: it is
 * escaped in the HTML and kept as is in the text version.
 */

// Core ships without DOM/Node typings; timers exist in every runtime we target.
declare function setTimeout(fn: () => void, ms: number): unknown;
declare function clearTimeout(handle: unknown): void;

/** What the installation looks like in a mail: always its light colors. */
export type MailBrand = {
	instanceName: string;
	/** Absolute URL of the light logo (public, served at `/brand/:id`), or `null`. */
	logoUrl: string | null;
	/** The light accent, already corrected for contrast, and the text that goes on it. */
	accent: string;
	accentText: string;
	/** The light neutrals of the installation's theme (tinted or gray); today's defaults when absent. */
	neutrals?: MailNeutrals;
	publicUrl: string;
	/** In place of "Sent with Ocicat"; `null` = none, `undefined` = that line. */
	footer: string | null | undefined;
};

export type MailNeutrals = Pick<
	BaseTokens,
	"bg" | "surface" | "border" | "text" | "text2"
>;

export type MailListItem = { text: string; url?: string; meta?: string };

export type MailBlock =
	| { kind: "heading" | "paragraph"; text: string }
	| { kind: "button"; text: string; url: string }
	| { kind: "list"; items: MailListItem[] };

/** The mails Ocicat writes, by the name an extension's `brand.mail` gets. */
export const MAIL_TEMPLATES = [
	"invitation",
	"notice",
	"digest",
	"verify_email",
	"password_reset",
	"test",
] as const;
export type MailTemplateName = (typeof MAIL_TEMPLATES)[number];

/**
 * What a template gets, besides `instanceName` and `instanceUrl`, which every
 * one does. All of it is plain text: escape it before it goes into HTML. A
 * list is the JSON of a `MailListItem[]`. No password and no token but the
 * mail's own link, which is a secret: never log it.
 */
export type MailTemplateVars = {
	invitation: { inviteUrl: string; workspaceName: string; inviterName: string };
	notice: {
		/** The notices listed (`NOTICE_MAIL_MAX_ITEMS` at most). */
		items: string;
		/** How many more there are, "0" for none. */
		more: string;
		inboxUrl: string;
		unsubscribeUrl: string;
	};
	digest: {
		/** `YYYY-MM-DD`. */
		day: string;
		unread: string;
		dueToday: string;
		overdue: string;
		cyclesEnding: string;
		unsubscribeUrl: string;
	};
	verify_email: { verifyUrl: string; personName: string };
	password_reset: { resetUrl: string; personName: string };
	test: Record<string, never>;
};

/**
 * How long Ocicat waits for what an extension's brand answers (a mail, CSS)
 * before it goes on with Community's.
 */
export const BRAND_WAIT_MS = 2_000;

/** The longest subject a module's mail may have, once on one line (RFC 5322 lines stop at 998). */
export const MAIL_SUBJECT_MAX = 200;
/** The longest HTML, and the longest text, a module's mail may have. */
export const MAIL_BODY_MAX = 1_000_000;
/** The longest footer a module may give, in characters. */
export const MAIL_FOOTER_MAX = 4_000;

const WORDS = {
	es: {
		unsubscribe: "Dejar de recibir estos correos",
		sentWith: "Enviado con Ocicat",
	},
	en: {
		unsubscribe: "Stop receiving these emails",
		sentWith: "Sent with Ocicat",
	},
} satisfies Record<Locale, Record<string, string>>;

const neutralsOf = (brand: MailBrand): MailNeutrals =>
	brand.neutrals ?? BASE_TOKENS.light;
const FONT =
	"-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** Only web links become links; anything else is left out. */
const linkable = (url: string | undefined): url is string =>
	url !== undefined && /^https?:\/\//i.test(url);

const esc = escapeHtml;
const lines = (s: string) => esc(s).replace(/\r?\n/g, "<br>");

function blockHtml(block: MailBlock, brand: MailBrand): string {
	const C = neutralsOf(brand);
	switch (block.kind) {
		case "heading":
			return `<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;font-weight:600;color:${C.text};">${lines(block.text)}</h1>`;
		case "paragraph":
			return `<p style="margin:0 0 16px;">${lines(block.text)}</p>`;
		case "button": {
			if (!linkable(block.url))
				return `<p style="margin:0 0 16px;">${lines(block.text)}</p>`;
			const colors = `background-color:${esc(brand.accent)};color:${esc(brand.accentText)};`;
			return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;"><tr><td style="border-radius:6px;background-color:${esc(brand.accent)};"><a href="${esc(block.url)}" style="display:inline-block;padding:10px 20px;border-radius:6px;font-weight:600;text-decoration:none;${colors}">${esc(block.text)}</a></td></tr></table>`;
		}
		case "list": {
			const items = block.items.map((item) => {
				const label = linkable(item.url)
					? `<a href="${esc(item.url)}" style="color:${esc(brand.accent)};text-decoration:underline;">${esc(item.text)}</a>`
					: esc(item.text);
				const meta =
					item.meta === undefined
						? ""
						: `<br><span style="font-size:13px;color:${C.text2};">${esc(item.meta)}</span>`;
				return `<li style="margin:0 0 8px;">${label}${meta}</li>`;
			});
			return `<ul style="margin:0 0 16px;padding:0 0 0 20px;">${items.join("")}</ul>`;
		}
	}
}

function blockText(block: MailBlock): string {
	switch (block.kind) {
		case "heading":
		case "paragraph":
			return block.text;
		case "button":
			return linkable(block.url) ? `${block.text}: ${block.url}` : block.text;
		case "list":
			return block.items
				.map((item) => {
					const meta = item.meta === undefined ? "" : ` (${item.meta})`;
					const url = linkable(item.url) ? `\n  ${item.url}` : "";
					return `- ${item.text}${meta}${url}`;
				})
				.join("\n");
	}
}

export function renderMail(
	brand: MailBrand,
	locale: Locale,
	body: MailBlock[],
	footer: { unsubscribeUrl?: string } = {},
): { text: string; html: string } {
	const words = WORDS[locale];
	const C = neutralsOf(brand);
	const unsubscribe = linkable(footer.unsubscribeUrl)
		? footer.unsubscribeUrl
		: null;
	const name = esc(brand.instanceName);
	const home = linkable(brand.publicUrl) ? brand.publicUrl : null;

	const mark = brand.logoUrl
		? `<img src="${esc(brand.logoUrl)}" alt="${name}" height="32" style="display:block;height:32px;width:auto;border:0;">`
		: name;
	const header = home
		? `<a href="${esc(home)}" style="color:${C.text};text-decoration:none;">${mark}</a>`
		: mark;
	const signature = brand.footer === undefined ? words.sentWith : brand.footer;
	const footerHtml = [
		unsubscribe
			? `<a href="${esc(unsubscribe)}" style="color:${C.text2};text-decoration:underline;">${esc(words.unsubscribe)}</a>`
			: null,
		signature === null ? null : lines(signature),
	]
		.filter((part) => part !== null)
		.join("<br>");

	const html = `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name}</title></head>
<body style="margin:0;padding:0;background-color:${C.surface};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${C.surface};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:${C.bg};border:1px solid ${C.border};border-radius:8px;">
<tr><td style="padding:20px 24px;border-bottom:1px solid ${C.border};font-family:${FONT};font-size:16px;font-weight:600;color:${C.text};">${header}</td></tr>
<tr><td style="padding:24px;font-family:${FONT};font-size:15px;line-height:1.5;color:${C.text};">${body.map((b) => blockHtml(b, brand)).join("")}</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;"><tr><td align="center" style="padding:16px 24px;font-family:${FONT};font-size:12px;line-height:1.5;color:${C.text2};">${footerHtml}</td></tr></table>
</td></tr></table>
</body></html>`;

	const text = [
		brand.instanceName,
		...body.map(blockText),
		[
			"—",
			home ? `${brand.instanceName}: ${home}` : brand.instanceName,
			unsubscribe ? `${words.unsubscribe}: ${unsubscribe}` : null,
			signature,
		]
			.filter((line) => line !== null)
			.join("\n"),
	].join("\n\n");

	return { text, html };
}

/**
 * The footer of the extension's brand. Without one of the module's, or when
 * it fails (anything but text up to `MAIL_FOOTER_MAX` or `null`), it is
 * Community's: "Sent with Ocicat" (`undefined`), or none when the brand hides
 * powered by.
 */
function brandFooter(
	ctx: Pick<Ctx, "hooks" | "log">,
	locale: Locale,
): string | null | undefined {
	const hooks = ctx.hooks.brand;
	const community = hooks?.hidePoweredBy ? null : undefined;
	if (!hooks?.mailFooter) return community;
	try {
		const footer: unknown = hooks.mailFooter(locale);
		if (footer === null) return null;
		if (typeof footer === "string" && footer.length <= MAIL_FOOTER_MAX)
			return footer.trim() === "" ? null : footer;
		// A promise, say: one that fails must not go unhandled.
		if (typeof footer !== "string")
			void Promise.resolve(footer).catch(() => {});
	} catch {
		// Never read: whatever a module throws, the mail goes out.
	}
	ctx.log.warn(
		`the extension's mail footer failed (or is over ${MAIL_FOOTER_MAX} characters): Community's is used`,
	);
	return community;
}

/**
 * The installation's name, light logo and light accent, and the footer of the
 * extension's brand in `locale`, for `renderMail`. Never inside a transaction:
 * that footer is the module's code.
 */
export async function loadMailBrand(
	ctx: Pick<Ctx, "db" | "log" | "publicUrl" | "hooks">,
	locale: Locale,
): Promise<MailBrand> {
	const theme = await getInstanceTheme(ctx);
	const light = theme.colors.light;
	return {
		instanceName: theme.name,
		logoUrl:
			theme.logo.light === null ? null : `${ctx.publicUrl}${theme.logo.light}`,
		accent: light.accent,
		accentText: light.accentContrast,
		neutrals: {
			bg: light.bg,
			surface: light.surface,
			border: light.border,
			text: light.text,
			text2: light.text2,
		},
		publicUrl: ctx.publicUrl,
		footer: brandFooter(ctx, locale),
	};
}

/** A subject fit for a header: one line, well-formed, trimmed. */
const headerLine = (text: string): string =>
	text
		.replace(/\p{Cs}/gu, "\ufffd")
		.replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
		.trim();

/** A module's answer as a mail, or `null` when it is not one (reading it may throw). */
function asMail(
	answer: unknown,
): { subject: string; html: string; text: string } | null {
	if (typeof answer !== "object" || answer === null) return null;
	const { subject, html, text } = answer as Record<string, unknown>;
	if (
		typeof subject !== "string" ||
		typeof html !== "string" ||
		typeof text !== "string"
	)
		return null;
	const line = headerLine(subject);
	if (
		line === "" ||
		line.length > MAIL_SUBJECT_MAX ||
		html.trim() === "" ||
		text.trim() === "" ||
		html.length > MAIL_BODY_MAX ||
		text.length > MAIL_BODY_MAX
	)
		return null;
	return { subject: line, html, text };
}

const LATE = Symbol("late");

/** The mail the module writes, or `null`, with a warning that never says what it threw. */
async function moduleMail(
	ctx: Pick<Ctx, "hooks" | "log">,
	template: MailTemplateName,
	locale: Locale,
	vars: () => Record<string, string>,
): Promise<{ subject: string; html: string; text: string } | null> {
	const hooks = ctx.hooks.brand;
	if (!hooks?.mail) return null;
	const q = { template, locale, vars: vars() };
	let timer: unknown;
	const late = new Promise<typeof LATE>((resolve) => {
		timer = setTimeout(() => resolve(LATE), BRAND_WAIT_MS);
	});
	let why = "failed";
	try {
		const answer: unknown = await Promise.race([hooks.mail(q), late]);
		if (answer === LATE) why = `did not answer in ${BRAND_WAIT_MS / 1000} s`;
		// The module's own way of saying "Ocicat's": nothing to warn about.
		else if (answer === null) return null;
		else {
			const mail = asMail(answer);
			if (mail) return mail;
			why = `answered no mail (or one over ${MAIL_SUBJECT_MAX} characters of subject or ${MAIL_BODY_MAX} of body)`;
		}
	} catch {
		// Never read nor logged: it may carry the vars, and their one-time links.
	} finally {
		clearTimeout(timer);
	}
	ctx.log.warn(
		`the extension's "${q.template}" mail ${why}: Community's is used`,
	);
	return null;
}

/**
 * The mail `name` with the installation's brand: the extension's template if
 * it answers one in time, else `renderMail`'s, which has no subject of its
 * own (the caller's stays). Never inside a transaction: it runs the module's
 * code and waits up to `BRAND_WAIT_MS` for it.
 */
export async function renderBrandedMail<N extends MailTemplateName>(
	ctx: Pick<Ctx, "hooks" | "log">,
	name: N,
	brand: MailBrand,
	locale: Locale,
	body: MailBlock[],
	footer: { unsubscribeUrl?: string },
	/** Or a function that builds them, called only when the module has a template. */
	vars: MailTemplateVars[N] | (() => MailTemplateVars[N]),
): Promise<{ subject?: string; text: string; html: string }> {
	const custom = await moduleMail(ctx, name, locale, () => ({
		...((typeof vars === "function" ? vars() : vars) as Record<string, string>),
		instanceName: brand.instanceName,
		instanceUrl: brand.publicUrl,
	}));
	return custom ?? renderMail(brand, locale, body, footer);
}
