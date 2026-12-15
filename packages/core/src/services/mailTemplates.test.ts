import {
	BASE_TOKENS,
	DEFAULT_ACCENT,
	DEFAULT_PRIORITY_APPEARANCE,
	resolveTheme,
} from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { instanceSettings } from "../db/schema";
import { createTestCtx } from "../testing/harness";
import { mailLocale } from "./mail";
import { loadMailBrand, type MailBrand, renderMail } from "./mailTemplates";

const brand: MailBrand = {
	instanceName: "Acme <Team>",
	logoUrl: null,
	accent: "#1a7f55",
	accentText: "#ffffff",
	publicUrl: "https://ocicat.test",
	footer: undefined,
};

const HOSTILE = `<script>alert("x")</script> & 'co'`;

describe("renderMail", () => {
	it("escapes every piece of text in the HTML and keeps it as is in the text", () => {
		const { text, html } = renderMail(brand, "es", [
			{ kind: "heading", text: HOSTILE },
			{ kind: "paragraph", text: HOSTILE },
			{ kind: "button", text: HOSTILE, url: "https://ocicat.test/a?b=1&c=2" },
			{
				kind: "list",
				items: [
					{ text: HOSTILE, meta: HOSTILE, url: "https://ocicat.test/t/1" },
				],
			},
		]);
		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
		expect(html).toContain("Acme &lt;Team&gt;");
		expect(html).not.toContain("Acme <Team>");
		expect(html).toContain('href="https://ocicat.test/a?b=1&amp;c=2"');
		expect(text).toContain(HOSTILE);
		expect(text).toContain("https://ocicat.test/a?b=1&c=2");
		expect(text).toContain("https://ocicat.test/t/1");
		expect(text).not.toContain("&lt;");
	});

	it("paints the button with the accent and its contrast text", () => {
		const { html } = renderMail(
			{ ...brand, accent: "#ffeb3b", accentText: "#1c1c1c" },
			"es",
			[{ kind: "button", text: "Open", url: "https://ocicat.test/x" }],
		);
		expect(html).toMatch(/background(-color)?:\s*#ffeb3b/);
		expect(html).toMatch(/[^-]color:\s*#1c1c1c/);
	});

	it("paints the page with the theme's light neutrals, today's without them", () => {
		const plain = renderMail(brand, "es", [{ kind: "paragraph", text: "Hi" }]);
		expect(plain.html).toContain(
			`background-color:${BASE_TOKENS.light.surface};`,
		);
		expect(plain.html).toContain(`color:${BASE_TOKENS.light.text};`);
		const neutrals = {
			bg: "#fffefe",
			surface: "#f9f7f6",
			border: "#e6e0dd",
			text: "#251a15",
			text2: "#6b5c56",
		};
		const { html } = renderMail({ ...brand, neutrals }, "es", [
			{ kind: "heading", text: "Hi" },
			{ kind: "list", items: [{ text: "a", meta: "b" }] },
		]);
		for (const hex of Object.values(neutrals)) expect(html).toContain(hex);
		for (const key of ["surface", "border", "text", "text2"] as const)
			expect(html).not.toContain(BASE_TOKENS.light[key]);
	});

	it("shows the installation's logo by its public URL, or its name without one", () => {
		const withLogo = renderMail(
			{ ...brand, logoUrl: "https://ocicat.test/brand/abc" },
			"es",
			[{ kind: "paragraph", text: "Hello" }],
		);
		expect(withLogo.html).toContain('src="https://ocicat.test/brand/abc"');
		expect(withLogo.html).toContain('alt="Acme &lt;Team&gt;"');
		const noLogo = renderMail(brand, "es", [
			{ kind: "paragraph", text: "Hello" },
		]);
		expect(noLogo.html).not.toContain("<img");
		expect(noLogo.html).toContain("Acme &lt;Team&gt;");
		expect(noLogo.text).toContain("Acme <Team>");
	});

	it("never links anything that is not http(s)", () => {
		const { html, text } = renderMail(brand, "es", [
			{ kind: "button", text: "Bad", url: "javascript:alert(1)" },
			{ kind: "list", items: [{ text: "Other", url: "data:text/html,x" }] },
		]);
		expect(html).not.toContain("javascript:");
		expect(html).not.toContain("data:text");
		expect(text).not.toContain("javascript:");
	});

	it("signs every mail with the fixed Ocicat line, in Spanish and in English", () => {
		const body = [{ kind: "paragraph" as const, text: "x" }];
		const es = renderMail(brand, "es", body);
		const en = renderMail(brand, "en", body);
		expect(es.text).toContain("Enviado con Ocicat");
		expect(es.html).toContain("Enviado con Ocicat");
		expect(en.text).toContain("Sent with Ocicat");
		expect(en.html).toContain("Sent with Ocicat");
		expect(es.html).toContain('lang="es"');
		expect(en.html).toContain('lang="en"');
	});

	it("adds the unsubscribe link to the footer only when given, in the reader's language", () => {
		const body = [{ kind: "paragraph" as const, text: "x" }];
		const url = "https://ocicat.test/unsubscribe/tok";
		const es = renderMail(brand, "es", body, { unsubscribeUrl: url });
		const en = renderMail(brand, "en", body, { unsubscribeUrl: url });
		expect(es.text).toContain(`Dejar de recibir estos correos: ${url}`);
		expect(es.html).toContain(`href="${url}"`);
		expect(es.html).toContain("Dejar de recibir estos correos");
		expect(en.text).toContain(`Stop receiving these emails: ${url}`);
		expect(en.html).toContain("Stop receiving these emails");
		const none = renderMail(brand, "es", body);
		expect(none.text).not.toContain("Dejar de recibir");
		expect(none.html).not.toContain("unsubscribe");
	});

	it("puts the body's first link before any other URL of the text", () => {
		const { text } = renderMail(brand, "es", [
			{ kind: "paragraph", text: "Hello" },
			{ kind: "button", text: "Accept", url: "https://ocicat.test/invite/t" },
		]);
		expect(text.match(/https:\/\/\S+/)?.[0]).toBe(
			"https://ocicat.test/invite/t",
		);
	});

	it("lists items with their meta, and the item without a link as plain text", () => {
		const { text, html } = renderMail(brand, "en", [
			{
				kind: "list",
				items: [
					{ text: "PUL-1 Fix it", meta: "Ana mentioned you" },
					{ text: "PUL-2 Ship", url: "https://ocicat.test/w/a/t/PUL-2" },
				],
			},
		]);
		expect(text).toContain("- PUL-1 Fix it (Ana mentioned you)");
		expect(text).toContain("- PUL-2 Ship\n  https://ocicat.test/w/a/t/PUL-2");
		expect(html).toContain("<li");
		expect(html).toContain('href="https://ocicat.test/w/a/t/PUL-2"');
	});
});

describe("loadMailBrand", () => {
	it("defaults: the name Ocicat, the default accent, no logo", async () => {
		const ctx = await createTestCtx();
		const b = await loadMailBrand(ctx, "es");
		const light = resolveTheme(DEFAULT_ACCENT).colors.light;
		expect(b).toEqual({
			instanceName: "Ocicat",
			logoUrl: null,
			accent: light.accent,
			accentText: light.accentContrast,
			neutrals: {
				bg: light.bg,
				surface: light.surface,
				border: light.border,
				text: light.text,
				text2: light.text2,
			},
			publicUrl: "https://ocicat.test",
			footer: undefined,
		});
	});

	it("uses the installation's name, its light logo by public URL and its corrected accent", async () => {
		const ctx = await createTestCtx();
		const logo = "0b7a3a5e-4b8f-4f3a-9f0e-0a1b2c3d4e5f";
		await ctx.db.insert(instanceSettings).values([
			{ key: "instance_name", value: "Acme" },
			{
				key: "appearance",
				value: JSON.stringify({
					accent: "#ffeb3b",
					logoLightId: logo,
					logoDarkId: null,
					faviconId: null,
					priorities: DEFAULT_PRIORITY_APPEARANCE,
					weekStartsOn: 1,
				}),
			},
		]);
		const b = await loadMailBrand(ctx, "es");
		const light = resolveTheme("#ffeb3b").colors.light;
		expect(b.neutrals?.surface).toBe(light.surface);
		expect(b.neutrals?.text2).toBe(light.text2);
		expect(b.instanceName).toBe("Acme");
		expect(b.logoUrl).toBe(`https://ocicat.test/brand/${logo}`);
		expect(b.accent).toBe(light.accent);
		expect(b.accentText).toBe(light.accentContrast);
	});
});

describe("loadMailBrand and the background tint", () => {
	it("takes plain grays when the installation turned the tint off", async () => {
		const ctx = await createTestCtx();
		await ctx.db.insert(instanceSettings).values({
			key: "appearance",
			value: JSON.stringify({
				accent: "#d9480f",
				logoLightId: null,
				logoDarkId: null,
				faviconId: null,
				tintBackgrounds: false,
				priorities: DEFAULT_PRIORITY_APPEARANCE,
				weekStartsOn: 1,
			}),
		});
		const b = await loadMailBrand(ctx, "en");
		const light = resolveTheme("#d9480f", { tint: false }).colors.light;
		expect(b.neutrals).toEqual({
			bg: light.bg,
			surface: light.surface,
			border: light.border,
			text: light.text,
			text2: light.text2,
		});
	});
});

describe("mailLocale", () => {
	it("is the person's language, English when there is none", () => {
		expect(mailLocale("es")).toBe("es");
		expect(mailLocale("en")).toBe("en");
		expect(mailLocale(undefined)).toBe("en");
		expect(mailLocale(null)).toBe("en");
		expect(mailLocale("fr")).toBe("en");
	});
});
