import { BASE_TOKENS, type Locale } from "@cactusdeck/pulso-shared";
import type { Ctx } from "../ctx";
import { getInstanceTheme } from "./appearance";
import { escapeHtml } from "./mail";

/**
 * Every mail Pulso sends, in one layout: the installation's logo (or name) on
 * top, the body, and a footer with the unsubscribe link when there is one and
 * the fixed "Sent with Pulso" line (removing it is not part of Community).
 * Plain HTML with inline styles (mail clients drop stylesheets) next to a
 * plain-text version that says the same. Everything given is text: it is
 * escaped in the HTML and kept as is in the text version.
 */

/** What the installation looks like in a mail: always its light colors. */
export type MailBrand = {
	instanceName: string;
	/** Absolute URL of the light logo (public, served at `/brand/:id`), or `null`. */
	logoUrl: string | null;
	/** The light accent, already corrected for contrast, and the text that goes on it. */
	accent: string;
	accentText: string;
	publicUrl: string;
};

export type MailListItem = { text: string; url?: string; meta?: string };

export type MailBlock =
	| { kind: "heading" | "paragraph"; text: string }
	| { kind: "button"; text: string; url: string }
	| { kind: "list"; items: MailListItem[] };

const WORDS = {
	es: {
		unsubscribe: "Dejar de recibir estos correos",
		sentWith: "Enviado con Pulso",
	},
	en: {
		unsubscribe: "Stop receiving these emails",
		sentWith: "Sent with Pulso",
	},
} satisfies Record<Locale, Record<string, string>>;

const C = BASE_TOKENS.light;
const FONT =
	"-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** Only web links become links; anything else is left out. */
const linkable = (url: string | undefined): url is string =>
	url !== undefined && /^https?:\/\//i.test(url);

const esc = escapeHtml;
const lines = (s: string) => esc(s).replace(/\r?\n/g, "<br>");

function blockHtml(block: MailBlock, brand: MailBrand): string {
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
	const footerHtml = [
		unsubscribe
			? `<a href="${esc(unsubscribe)}" style="color:${C.text2};text-decoration:underline;">${esc(words.unsubscribe)}</a>`
			: null,
		esc(words.sentWith),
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
			words.sentWith,
		]
			.filter((line) => line !== null)
			.join("\n"),
	].join("\n\n");

	return { text, html };
}

/** The installation's name, light logo and light accent, for `renderMail`. */
export async function loadMailBrand(
	ctx: Pick<Ctx, "db" | "log" | "publicUrl">,
): Promise<MailBrand> {
	const theme = await getInstanceTheme(ctx);
	const light = theme.colors.light;
	return {
		instanceName: theme.name,
		logoUrl:
			theme.logo.light === null ? null : `${ctx.publicUrl}${theme.logo.light}`,
		accent: light.accent,
		accentText: light.accentContrast,
		publicUrl: ctx.publicUrl,
	};
}
