import {
	BRAND_WAIT_MS,
	createInvitation,
	loadMailBrand,
	renderBrandedMail,
	runTx,
	updateInstanceAppearance,
} from "@cactusdeck/pulso-core";
import {
	InstanceDTO,
	PulsoJson,
	type ThemeDTO,
	themeToCss,
} from "@cactusdeck/pulso-shared";
import { createTransport } from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mintToken } from "../testing/bearer";
import { makeTestApp, SETUP_BODY } from "../testing/client";
import { bootMcp } from "../testing/mcp";
import { deferred, sleep, within } from "../testing/shutdown";
import { bootWork } from "../testing/work";
import { BRAND_CSS_TTL_MS } from "./brand";
import { sampleExtension } from "./testing/sampleExtension";
import type { BrandParts } from "./types";

// The brand seams, through the host, HTTP and MCP. A mail carries one-time
// links: no assertion here prints one.

afterEach(() => {
	vi.restoreAllMocks();
});

const COMMUNITY = { showPoweredBy: true, appName: "Pulso", mcpName: "ocicat" };
const SECRET = "https://pulso.test/invite/the-secret-token";
const MARKER = "the template failed on purpose";
const CUSTOM = { subject: "Asunto", html: "<p>Custom</p>", text: "Custom" };

/** The sample with exactly this brand (anything, garbage included). */
const branded = (brand: unknown, parts: Record<string, unknown> = {}) =>
	sampleExtension({ parts: { ...parts, brand } });

/** What a module could throw that cannot be read. */
function unreadable(): unknown {
	const self: object = new Proxy(
		{},
		{
			get() {
				throw self;
			},
			getPrototypeOf() {
				throw self;
			},
		},
	);
	return self;
}

async function world(instanceName = "Acme") {
	const t = await makeTestApp();
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string };
	}>("/setup", { ...SETUP_BODY, instanceName });
	const admin = {
		kind: "user",
		userId: setup.body.user.id,
		via: "web",
	} as const;
	const anon = t.client({ origin: null });
	const instance = async () =>
		InstanceDTO.parse((await anon.get("/instance")).body);
	const css = (headers?: Record<string, string>) =>
		anon.get("/theme.css", headers);
	const activate = async (brand: unknown, parts?: Record<string, unknown>) => {
		const status = await t.extensions.activate(branded(brand, parts));
		expect(status.state).toBe("active");
	};
	/** An invitation's mail (its link is never printed). */
	const invite = async (email = "new@example.com") => {
		const { ctx } = t;
		const before = ctx.sent.length;
		await createInvitation(ctx, admin, setup.body.workspace.id, {
			email,
			role: "member",
			teamIds: [],
		});
		const mail = ctx.sent[before];
		if (!mail) throw new Error("no mail went out");
		return mail;
	};
	return { t, ana, anon, admin, instance, css, activate, invite };
}

describe("/instance says the brand", () => {
	it("without an extension it is Pulso, whatever the installation is called", async () => {
		const w = await world("Acme");
		const instance = await w.instance();
		expect(instance.name).toBe("Acme");
		expect(instance.branding).toEqual(COMMUNITY);
	});

	it("an extension without brand changes nothing", async () => {
		const w = await world();
		await w.activate(undefined);
		expect((await w.instance()).branding).toEqual(COMMUNITY);
		await w.activate({});
		expect((await w.instance()).branding).toEqual(COMMUNITY);
	});

	it("hides powered by and renames the app", async () => {
		const w = await world();
		await w.activate({ showPoweredBy: false, appName: "  Board  " });
		expect((await w.instance()).branding).toEqual({
			showPoweredBy: false,
			appName: "Board",
			mcpName: "ocicat",
		});
	});

	it('"instance" is the installation\'s name, as it changes', async () => {
		const w = await world("Acme");
		await w.activate({ appName: "instance" });
		expect((await w.instance()).branding.appName).toBe("Acme");
		await updateInstanceAppearance(w.t.ctx, w.admin, { name: "Taller" });
		expect((await w.instance()).branding.appName).toBe("Taller");
	});

	it.each([
		["empty", ""],
		["blank", "   "],
		["too long", "x".repeat(61)],
		["with a line break", "Acme\nCorp"],
		["with a separator", "Acme\u2028Corp"],
		["invisible", "\u200b"],
		["with an invisible character", "Ac\u200bme"],
		["with a right-to-left override", "Acme\u202eCorp"],
		["with a bidi isolate", "\u2066Acme\u2069"],
		["with a byte order mark", "\ufeffAcme"],
		["not text", 7],
		["unreadable", { toString: () => "Acme" }],
	])(
		"an appName that is %s is ignored, with a warning",
		async (_n, appName) => {
			const w = await world();
			await w.activate({ appName });
			expect((await w.instance()).branding).toEqual(COMMUNITY);
			expect(w.t.ctx.warnings.join()).toContain("brand.appName");
		},
	);

	it.each(["false", 0, null])(
		"a showPoweredBy that is not a boolean (%j) keeps the credit",
		async (showPoweredBy) => {
			const w = await world();
			await w.activate({ showPoweredBy });
			expect((await w.instance()).branding.showPoweredBy).toBe(true);
			expect(w.t.ctx.warnings.join()).toContain("brand.showPoweredBy");
		},
	);

	it("is read once, when activated", async () => {
		const w = await world();
		const brand: BrandParts = { showPoweredBy: false, appName: "One" };
		await w.activate(brand);
		brand.showPoweredBy = true;
		brand.appName = "Two";
		brand.mailFooter = () => "Two";
		expect((await w.instance()).branding).toEqual({
			showPoweredBy: false,
			appName: "One",
			mcpName: "ocicat",
		});
		// Its showPoweredBy: false, read then, and not the footer added since.
		expect((await loadMailBrand(w.t.ctx, "es")).footer).toBeNull();
	});

	it("goes with the extension, and ocicat.json never carries it", async () => {
		const w = await world();
		await w.activate({ showPoweredBy: false, appName: "Board" });
		const doc = await w.anon.get("/.well-known/ocicat.json");
		expect(PulsoJson.safeParse(doc.body).success).toBe(true);
		expect(doc.text).not.toContain("Board");
		expect(doc.text).not.toContain("branding");
		await w.t.extensions.deactivate();
		expect((await w.instance()).branding).toEqual(COMMUNITY);
	});
});

describe("a brand the host cannot take", () => {
	it.each([
		["null", null, "brand no es un objeto"],
		["not an object", "Acme", "brand no es un objeto"],
		["css is not a function", { css: "body{}" }, "brand.css"],
		["mail is not a function", { mail: {} }, "brand.mail"],
		["mailFooter is not a function", { mailFooter: "Pie" }, "brand.mailFooter"],
		[
			"reading it throws",
			{
				get appName(): string {
					throw unreadable();
				},
			},
			"cannot be read",
		],
	])(
		"%s: the activation fails and nothing is plugged",
		async (_n, brand, says) => {
			const w = await world();
			const status = await w.t.extensions.activate(branded(brand));
			expect(status).toMatchObject({
				state: "failed",
				text: { es: expect.stringContaining(says as string) },
			});
			expect(w.t.ctx.hooks.brand).toBeNull();
			expect((await w.instance()).branding).toEqual(COMMUNITY);
		},
	);

	it("a start that fails takes the brand out again", async () => {
		const w = await world();
		const status = await w.t.extensions.activate(
			branded(
				{ showPoweredBy: false, mailFooter: () => null, css: async () => "x" },
				{
					start: async () => {
						throw new Error("does not start");
					},
				},
			),
		);
		expect(status.state).toBe("failed");
		expect(w.t.ctx.hooks.brand).toBeNull();
		expect((await w.instance()).branding).toEqual(COMMUNITY);
		expect((await w.css()).text).not.toContain("\nx");
	});
});

describe("/theme.css with the module's CSS", () => {
	const HOSTILE = `.a::after{content:"</style><script>alert(1)</script> < & \ud83c\udf35"}`;

	it("ends with it, as a stylesheet, and the ETag follows", async () => {
		const w = await world();
		const base = await w.css();
		const before = base.res.headers.get("etag") as string;
		let css = HOSTILE;
		await w.activate({ css: async () => css });

		const res = await w.css({ "if-none-match": before });
		expect(res.status).toBe(200);
		expect(res.text).toBe(`${base.text}\n${HOSTILE}`);
		expect(res.res.headers.get("content-type")).toBe("text/css; charset=utf-8");
		expect(res.res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(res.res.headers.get("cache-control")).toBe("no-cache");
		const etag = res.res.headers.get("etag") as string;
		expect(etag).not.toBe(before);
		expect((await w.css({ "if-none-match": etag })).status).toBe(304);

		css = ".b{}";
		// Asked again once what it answered is a minute old.
		expect((await w.css({ "if-none-match": etag })).status).toBe(304);
		w.t.ctx.advance(BRAND_CSS_TTL_MS);
		const changed = await w.css({ "if-none-match": etag });
		expect(changed.status).toBe(200);
		expect(changed.text.endsWith(".b{}")).toBe(true);
		expect(changed.res.headers.get("etag")).not.toBe(etag);

		await w.t.extensions.deactivate();
		const after = await w.css();
		expect(after.text).toBe(base.text);
		expect(after.res.headers.get("etag")).toBe(before);
	});

	it("asks the module once a minute at most, concurrent requests included", async () => {
		const w = await world();
		let asked = 0;
		await w.activate({
			css: async () => {
				asked++;
				await sleep(50);
				return `.n${asked}{}`;
			},
		});
		const [a, b] = await Promise.all([w.css(), w.css()]);
		expect(a.text.endsWith(".n1{}")).toBe(true);
		expect(b.text).toBe(a.text);
		expect((await w.css()).text).toBe(a.text);
		expect(asked).toBe(1);
		w.t.ctx.advance(BRAND_CSS_TTL_MS - 1);
		await w.css();
		expect(asked).toBe(1);
		w.t.ctx.advance(1);
		expect((await w.css()).text.endsWith(".n2{}")).toBe(true);
		expect(asked).toBe(2);
		// A new activation asks at once.
		await w.activate({ css: async () => ".fresh{}" });
		expect((await w.css()).text.endsWith(".fresh{}")).toBe(true);
	});

	it("a failing CSS is asked, and said, once a minute at most", async () => {
		const w = await world();
		let asked = 0;
		await w.activate({
			css: async () => {
				asked++;
				throw new Error("no CSS");
			},
		});
		for (let i = 0; i < 5; i++) await w.css();
		const said = () =>
			w.t.ctx.warnings.filter((m) => m.includes("brand.css failed")).length;
		expect([asked, said()]).toEqual([1, 1]);
		w.t.ctx.advance(BRAND_CSS_TTL_MS);
		await w.css();
		expect([asked, said()]).toEqual([2, 2]);
	});

	it("keeps the installation's colors in front", async () => {
		const w = await world();
		await w.activate({ css: async () => "x{}" });
		await w.ana.patch("/admin/appearance", { accent: "#0a7a3c" });
		const { body } = await w.anon.get<{ theme: ThemeDTO }>(
			"/.well-known/ocicat.json",
		);
		expect((await w.css()).text).toBe(`${themeToCss(body.theme.colors)}\nx{}`);
	});

	it("takes 256 KB of CSS; over it, serves the theme alone and warns once", async () => {
		const w = await world();
		const base = await w.css();
		const cap = 256 * 1024;
		// Bytes, not characters: "é" is two.
		let css = `/*${"é".repeat((cap - 4) / 2)}*/`;
		await w.activate({ css: async () => css });
		expect((await w.css()).text.endsWith(css)).toBe(true);
		css += "x";
		w.t.ctx.advance(BRAND_CSS_TTL_MS);
		for (let i = 0; i < 3; i++) {
			const res = await w.css();
			expect([res.status, res.text === base.text]).toEqual([200, true]);
			expect(res.res.headers.get("etag")).toBe(base.res.headers.get("etag"));
		}
		const said = w.t.ctx.warnings.filter((m) => m.includes("brand.css"));
		expect(said.length).toBe(1);
		expect(said[0]).toContain("256 KB");
		// A new activation may warn again.
		await w.activate({ css: async () => css });
		await w.css();
		expect(w.t.ctx.warnings.filter((m) => m.includes("brand.css")).length).toBe(
			2,
		);
	});

	it("empty CSS changes nothing", async () => {
		const w = await world();
		const base = await w.css();
		await w.activate({ css: async () => "" });
		const res = await w.css();
		expect(res.text).toBe(base.text);
		expect(res.res.headers.get("etag")).toBe(base.res.headers.get("etag"));
		expect(w.t.ctx.warnings.length).toBe(0);
	});

	it("is called on the brand it came in", async () => {
		const w = await world();
		await w.activate({
			rules: "y{}",
			async css() {
				return (this as unknown as { rules: string }).rules;
			},
		});
		expect((await w.css()).text.endsWith("\ny{}")).toBe(true);
	});

	it.each([
		[
			"throws",
			() => {
				throw new Error("no CSS");
			},
		],
		["rejects", () => Promise.reject(new Error("no CSS"))],
		["rejects with what cannot be read", () => Promise.reject(unreadable())],
		["answers what cannot be read", () => unreadable()],
		["answers nothing", async () => undefined],
		["answers bytes", async () => new Uint8Array([46])],
	])("CSS that %s leaves Community's, with a warning", async (_n, css) => {
		const w = await world();
		const base = await w.css();
		await w.activate({ css });
		const res = await w.css();
		expect([res.status, res.text]).toEqual([200, base.text]);
		expect(res.res.headers.get("etag")).toBe(base.res.headers.get("etag"));
		expect(w.t.ctx.warnings.join()).toContain("[ext:sample]");
	});

	it("CSS that never answers is let go", {
		timeout: BRAND_WAIT_MS + 8_000,
	}, async () => {
		const w = await world();
		const base = await w.css();
		await w.activate({ css: () => new Promise(() => {}) });
		const res = await within(w.css(), BRAND_WAIT_MS + 2_000);
		expect(res === "late" ? res : [res.status, res.text]).toEqual([
			200,
			base.text,
		]);
		// Let go: a deactivation does not wait for it.
		expect(await within(w.t.extensions.deactivate(), 1_000)).not.toBe("late");
	});

	it("dispose waits for the CSS being written", async () => {
		const w = await world();
		const gate = deferred();
		const entered = deferred();
		const order: string[] = [];
		await w.activate(
			{
				css: async () => {
					entered.resolve();
					await gate.promise;
					order.push("css");
					return "z{}";
				},
			},
			{ dispose: async () => void order.push("dispose") },
		);
		const res = w.css();
		await entered.promise;
		const off = w.t.extensions.deactivate();
		await sleep(50);
		gate.resolve();
		expect((await res).text.endsWith("z{}")).toBe(true);
		await off;
		expect(order).toEqual(["css", "dispose"]);
	});

	it("a shutdown takes no new /theme.css and asks the module nothing", async () => {
		const w = await world();
		const css = vi.fn(async () => "x{}");
		await w.activate({ css });
		w.t.intake.refuseNew();
		expect((await w.css()).status).toBe(503);
		expect((await w.anon.get("/instance")).status).toBe(503);
		expect(css).not.toHaveBeenCalled();
	});
});

describe("the mail seams through the host", () => {
	it("plug in and out with the extension", async () => {
		const w = await world();
		await w.activate({
			mail: async () => CUSTOM,
			mailFooter: () => "Acme footer",
		});
		const mail = await w.invite();
		// Compared, not printed: Community's would show its link.
		expect([
			mail.subject,
			mail.html === CUSTOM.html,
			mail.text === CUSTOM.text,
		]).toEqual([CUSTOM.subject, true, true]);
		expect((await loadMailBrand(w.t.ctx, "es")).footer).toBe("Acme footer");

		await w.t.extensions.deactivate();
		expect(w.t.ctx.hooks.brand).toBeNull();
		const plain = await w.invite("another@example.com");
		expect(plain.subject).not.toBe(CUSTOM.subject);
		expect(plain.text.includes("Enviado con Pulso")).toBe(true);
	});

	it("showPoweredBy false takes the credit off Pulso's mails too", async () => {
		const w = await world();
		await w.activate({ showPoweredBy: false });
		const mail = await w.invite();
		expect(mail.text.includes("Enviado con Pulso")).toBe(false);
		expect(mail.html.includes("Enviado con Pulso")).toBe(false);
		expect(mail.text.includes("/invite/")).toBe(true);
		await w.activate({ showPoweredBy: false, mailFooter: () => "Pie" });
		const own = await w.invite("another@example.com");
		expect([
			own.text.includes("Pie"),
			own.text.includes("Enviado con"),
		]).toEqual([true, false]);
		await w.activate({ appName: "Board" });
		const named = await w.invite("third@example.com");
		expect(named.text.includes("Enviado con Pulso")).toBe(true);
	});

	it("only the footer: Community's mail with it", async () => {
		const w = await world();
		await w.activate({ mailFooter: () => null });
		const mail = await w.invite();
		expect(mail.text.includes("Enviado con Pulso")).toBe(false);
		expect(mail.html.includes("Enviado con Pulso")).toBe(false);
		expect(mail.text.includes("/invite/")).toBe(true);
		expect(w.t.ctx.warnings.length).toBe(0);
	});

	it("are called on the brand they came in", async () => {
		const w = await world();
		await w.activate({
			own: CUSTOM,
			async mail() {
				return (this as unknown as { own: typeof CUSTOM }).own;
			},
			mailFooter() {
				return (this as unknown as { own: typeof CUSTOM }).own.text;
			},
		});
		expect((await w.invite()).subject).toBe(CUSTOM.subject);
		expect((await loadMailBrand(w.t.ctx, "es")).footer).toBe(CUSTOM.text);
	});

	it.each([
		["an error with the link", () => new Error(SECRET)],
		["a fixed text after reading the vars", () => new Error(MARKER)],
		["what cannot be read", () => unreadable()],
	])(
		"a template that throws %s: Community's mail, and the link is nowhere in the log",
		async (_n, thrown) => {
			const w = await world();
			const printed = [
				vi.spyOn(console, "error").mockImplementation(() => {}),
				vi.spyOn(console, "warn").mockImplementation(() => {}),
				vi.spyOn(console, "log").mockImplementation(() => {}),
			];
			await w.activate({
				mail: async () => {
					throw thrown();
				},
			});
			const mail = await w.invite();
			expect(mail.text.includes("Enviado con Pulso")).toBe(true);
			const said = [
				...w.t.ctx.warnings,
				...printed.flatMap((spy) => spy.mock.calls.map((args) => args.join())),
			].join("\n");
			expect(w.t.ctx.warnings.length).toBe(1);
			expect(said.includes("/invite/")).toBe(false);
		},
	);

	it("a subject with line breaks injects no header", async () => {
		const w = await world();
		await w.activate({
			mail: async () => ({
				...CUSTOM,
				subject: "Hello\r\nBcc: thief@example.com\r\n\r\nbody",
			}),
		});
		const mail = await w.invite();
		expect(mail.subject).toBe("Hello Bcc: thief@example.com body");
		// What nodemailer would put on the wire, without sending it.
		const { message } = await createTransport({
			streamTransport: true,
			buffer: true,
		}).sendMail({ from: "pulso@example.com", ...mail });
		const head = String(message).split("\r\n\r\n")[0] ?? "";
		expect(/^bcc:/im.test(head)).toBe(false);
	});

	it("dispose waits for a mail being written", async () => {
		const w = await world();
		const gate = deferred();
		const entered = deferred();
		const order: string[] = [];
		await w.activate(
			{
				mail: async () => {
					entered.resolve();
					await gate.promise;
					order.push("mail");
					return CUSTOM;
				},
			},
			{ dispose: async () => void order.push("dispose") },
		);
		const mail = w.invite();
		await entered.promise;
		const off = w.t.extensions.deactivate();
		await sleep(50);
		gate.resolve();
		expect((await mail).subject).toBe(CUSTOM.subject);
		await off;
		expect(order).toEqual(["mail", "dispose"]);
	});

	it("a template held by the host is not asked again once unplugged", async () => {
		const w = await world();
		const mail = vi.fn(async () => CUSTOM);
		await w.activate({ mail });
		const held = w.t.ctx.hooks.brand;
		await w.t.extensions.deactivate();
		const answer = await held?.mail?.({
			template: "test",
			locale: "es",
			vars: {},
		});
		expect(answer).toBeNull();
		expect(mail).not.toHaveBeenCalled();
	});

	it("a template that never answers holds no write, and no deactivation", {
		timeout: BRAND_WAIT_MS + 8_000,
	}, async () => {
		const w = await world();
		const entered = deferred();
		await w.activate({
			mail: () => {
				entered.resolve();
				return new Promise(() => {});
			},
		});
		const mail = w.invite();
		await entered.promise;
		expect(
			await within(
				runTx(w.t.ctx, async () => {}),
				1_000,
			),
		).not.toBe("late");
		expect((await mail).text.includes("Enviado con Pulso")).toBe(true);
		expect(await within(w.t.extensions.deactivate(), 1_000)).not.toBe("late");
	});

	it("the brand stays while a shutdown drains", async () => {
		const w = await world();
		await w.activate({
			showPoweredBy: false,
			mcpName: "acme",
			css: async () => "x{}",
			mail: async () => CUSTOM,
		});
		w.t.extensions.drain();
		expect((await w.instance()).branding.showPoweredBy).toBe(false);
		expect((await w.css()).text.endsWith("x{}")).toBe(true);
		expect(w.t.extensions.mcpName()).toBe("acme");
		const sent = await renderBrandedMail(
			w.t.ctx,
			"test",
			await loadMailBrand(w.t.ctx, "es"),
			"es",
			[],
			{},
			{},
		);
		expect(sent.subject).toBe(CUSTOM.subject);
		await w.t.extensions.deactivate();
	});

	it("past the drain's 5 s the module is not asked, and nothing waits for it", {
		timeout: 15_000,
	}, async () => {
		const w = await world();
		const mail = vi.fn(async () => CUSTOM);
		const css = vi.fn(async () => "x{}");
		await w.activate({ mail, css, mailFooter: () => "Acme footer" });
		w.t.extensions.drain();
		await sleep(5_100);
		const started = Date.now();
		const sent = await w.invite();
		expect(await w.t.extensions.brandCss()).toBe("");
		expect(Date.now() - started).toBeLessThan(1_000);
		expect([mail, css].map((f) => f.mock.calls.length)).toEqual([0, 0]);
		// The brand itself is still in force.
		expect(sent.text.includes("Acme footer")).toBe(true);
		await w.t.extensions.deactivate();
	});

	it("a template reached while the activation commits is the module's", async () => {
		const w = await world();
		const db = w.t.ctx.db;
		const original = db.transaction;
		const plugged = deferred();
		const commit = deferred();
		// The swap's commit waits: the hooks are in, `active()` not yet.
		db.transaction = (async (...args: Parameters<typeof original>) => {
			const result = await original.apply(db, args);
			if (w.t.ctx.hooks.brand) {
				plugged.resolve();
				await commit.promise;
			}
			return result;
		}) as typeof original;
		try {
			const activating = w.activate({ mail: async () => CUSTOM });
			await plugged.promise;
			expect(w.t.extensions.active()).toBeNull();
			const answer = await w.t.ctx.hooks.brand?.mail?.({
				template: "test",
				locale: "es",
				vars: {},
			});
			commit.resolve();
			await activating;
			expect(answer).toEqual(CUSTOM);
		} finally {
			commit.resolve();
			db.transaction = original;
		}
		await w.t.extensions.deactivate();
	});

	it("the next extension's brand replaces the last one's", async () => {
		const w = await world();
		await w.activate({ appName: "One", mailFooter: () => "One" });
		const two = sampleExtension({
			id: "second",
			parts: { brand: { appName: "Two" } },
		});
		expect((await w.t.extensions.activate(two)).state).toBe("active");
		expect((await w.instance()).branding.appName).toBe("Two");
		expect((await loadMailBrand(w.t.ctx, "es")).footer).toBeUndefined();
	});
});

describe("the MCP server's name", () => {
	async function agent() {
		const r = await bootMcp();
		const { token } = await mintToken(r.ana, r.ws.id, { scope: "read" });
		const name = async () => (await r.connect(token)).getServerVersion()?.name;
		return { r, name };
	}

	it("is ocicat without an extension", async () => {
		const { name } = await agent();
		expect(await name()).toBe("ocicat");
	});

	it("/instance says it, for the web's connection snippets", async () => {
		const w = await world();
		expect((await w.instance()).branding.mcpName).toBe("ocicat");
		await w.activate({ mcpName: "acme" });
		expect((await w.instance()).branding.mcpName).toBe("acme");
		await w.activate({ mcpName: "Not Valid" });
		expect((await w.instance()).branding.mcpName).toBe("ocicat");
	});

	it("is the module's for new sessions, and only while it is active", async () => {
		const { r, name } = await agent();
		await r.t.extensions.activate(branded({ mcpName: "acme" }));
		expect(await name()).toBe("acme");
		await r.t.extensions.deactivate();
		expect(await name()).toBe("ocicat");
	});

	it.each([
		["empty", ""],
		["uppercase", "Acme"],
		["with a space", "ac me"],
		["with a line break", "acme\n"],
		["with an underscore", "ac_me"],
		["33 long", "a".repeat(33)],
		["not text", 7],
		["only text-like", { toString: () => "acme" }],
	])("one that is %s is ignored", async (_n, mcpName) => {
		const { r, name } = await agent();
		expect((await r.t.extensions.activate(branded({ mcpName }))).state).toBe(
			"active",
		);
		expect(await name()).toBe("ocicat");
		expect(r.t.ctx.warnings.join()).toContain("brand.mcpName");
	});

	it("takes 32 characters", async () => {
		const { r, name } = await agent();
		const long = `a-${"9".repeat(30)}`;
		await r.t.extensions.activate(branded({ mcpName: long }));
		expect(await name()).toBe(long);
	});
});

describe("the neutral sample's brand", () => {
	it("has every part and escapes what reaches the HTML", async () => {
		const w = await bootWork();
		expect((await w.t.extensions.activate(sampleExtension())).state).toBe(
			"active",
		);
		const instance = InstanceDTO.parse(
			(await w.t.client().get("/instance")).body,
		);
		expect(instance.branding).toEqual({
			showPoweredBy: false,
			appName: "Sample",
			mcpName: "sample",
		});
		expect(w.t.extensions.mcpName()).toBe("sample");
		expect((await w.t.client().get("/theme.css")).text).toContain(
			"/* sample */",
		);
		expect((await loadMailBrand(w.t.ctx, "en")).footer).toBe(
			"Sent with Sample",
		);
		const mail = await renderBrandedMail(
			w.t.ctx,
			"invitation",
			await loadMailBrand(w.t.ctx, "es"),
			"es",
			[],
			{},
			{
				inviteUrl: "https://pulso.test/invite/x",
				inviterName: "<b>Ana</b>",
				workspaceName: "Team",
			},
		);
		expect(mail.subject).toBe("Sample: invitation");
		expect(mail.html).toContain("&lt;b&gt;Ana&lt;/b&gt;");
		expect(mail.html).not.toContain("<b>Ana");
	});
});
