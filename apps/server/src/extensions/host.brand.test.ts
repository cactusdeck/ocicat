import {
	afterCommitIdle,
	createWorkspace,
	getInstanceTheme,
	loadMailBrand,
	renderBrandedMail,
	runTx,
} from "@cactusdeck/pulso-core";
import { InstanceDTO, type LiveEvent } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { mintToken } from "../testing/bearer";
import { bootMcp } from "../testing/mcp";
import { deferred, within } from "../testing/shutdown";
import { bootWork } from "../testing/work";
import { sampleExtension } from "./testing/sampleExtension";
import type { BrandParts, HostApi } from "./types";

// `host.brand.set`: an active extension changes its brand without being
// activated again. One swap inside a transaction (the brand core sees,
// `/instance`, the MCP name for new sessions, the CSS asked again) and, after
// the commit, a `theme` per workspace so that open tabs ask for `/instance`.

const COMMUNITY = { showPoweredBy: true, appName: "Pulso", mcpName: "ocicat" };

async function world() {
	const w = await bootWork();
	const anon = w.t.client({ origin: null });
	const instance = async () =>
		InstanceDTO.parse((await anon.get("/instance")).body);
	const css = async () => (await anon.get("/theme.css")).text;
	/** The neutral sample, active, with its own brand (Sample, sample, its CSS and mails). */
	const activate = async (
		options: Parameters<typeof sampleExtension>[0] = {},
	) => {
		const ext = sampleExtension(options);
		expect((await w.t.extensions.activate(ext)).state).toBe("active");
		return ext;
	};
	const hostOf = (ext: ReturnType<typeof sampleExtension>) =>
		ext.probe.host as HostApi;
	/** The test mail as it would go out now (no link in it to print). */
	const testMail = async () =>
		renderBrandedMail(
			w.t.ctx,
			"test",
			await loadMailBrand(w.t.ctx, "es"),
			"es",
			[{ kind: "paragraph", text: "Hello" }],
			{},
			{},
		);
	/** The `theme` events published since `from`. */
	const themes = (from: number) =>
		w.t.ctx.published
			.slice(from)
			.map((item) => item.event)
			.filter(
				(e): e is Extract<LiveEvent, { type: "theme" }> => e.type === "theme",
			);
	return { ...w, anon, instance, css, activate, hostOf, testMail, themes };
}

describe("host.brand.set changes the brand of the active extension", () => {
	it("replaces it whole: /instance and the mails", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		expect((await w.instance()).branding).toEqual({
			showPoweredBy: false,
			appName: "Sample",
			mcpName: "sample",
		});

		expect(await host.brand.set({})).toEqual({ applied: true, ignored: [] });
		expect((await w.instance()).branding).toEqual(COMMUNITY);
		expect((await w.testMail()).text).toContain("Enviado con Pulso");

		expect(
			await host.brand.set({ appName: "Acme", showPoweredBy: false }),
		).toEqual({ applied: true, ignored: [] });
		expect((await w.instance()).branding).toEqual({
			appName: "Acme",
			showPoweredBy: false,
			mcpName: "ocicat",
		});
		const mail = await w.testMail();
		expect([
			mail.text.includes("Enviado con Pulso"),
			mail.html.includes("Enviado con Pulso"),
			mail.subject?.startsWith("Sample") ?? false,
		]).toEqual([false, false, false]);
		// What core says the app is called.
		expect(w.t.ctx.hooks.brand?.appName).toBe("Acme");
	});

	it('"instance" is the installation\'s name, read in the change', async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		await w.ana.patch("/admin/appearance", { name: "Taller" });
		await host.brand.set({ appName: "instance" });
		expect((await w.instance()).branding.appName).toBe("Taller");
		expect(w.t.ctx.hooks.brand?.appName).toBe("Taller");
		await w.ana.patch("/admin/appearance", { name: "Factory" });
		await afterCommitIdle(w.t.ctx);
		expect((await w.instance()).branding.appName).toBe("Factory");
	});

	it("the CSS is asked again at once, without waiting for the minute", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		expect((await w.css()).endsWith("/* sample */\n")).toBe(true);
		await host.brand.set({ css: async () => "a{}" });
		expect((await w.css()).endsWith("a{}")).toBe(true);
		await host.brand.set({});
		expect((await w.css()).includes("sample")).toBe(false);
	});

	it("a new MCP session takes the new name; an open one keeps its own", async () => {
		const r = await bootMcp();
		const ext = sampleExtension({ parts: { brand: {} } });
		expect((await r.t.extensions.activate(ext)).state).toBe("active");
		const host = ext.probe.host as HostApi;
		const { token } = await mintToken(r.ana, r.ws.id, { scope: "read" });
		const open = await r.connect(token);
		expect(open.getServerVersion()?.name).toBe("ocicat");

		await host.brand.set({ mcpName: "acme" });
		const fresh = await r.connect(token);
		expect(fresh.getServerVersion()?.name).toBe("acme");
		expect(open.getServerVersion()?.name).toBe("ocicat");
		// The open one still answers.
		expect((await open.listTools()).tools.length).toBeGreaterThan(0);
	});

	it("an invalid value is ignored, said and listed, and that part stays as it was", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		await host.brand.set({ appName: "Acme", showPoweredBy: false });
		const before = w.t.ctx.warnings.length;
		expect(
			await host.brand.set({ appName: "a‮b", showPoweredBy: false }),
		).toEqual({
			applied: true,
			ignored: ["appName"],
		});
		const said = w.t.ctx.warnings.slice(before);
		expect(said).toHaveLength(1);
		expect(said[0]).toContain("[ext:sample]");
		expect(said[0]).toContain("brand.appName");
		expect((await w.instance()).branding.appName).toBe("Acme");
		expect(w.t.ctx.hooks.brand?.appName).toBe("Acme");
	});

	it("a callback that is not a function is ignored and listed, not fatal", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		const garbage = {
			css: "body{}",
			mail: {},
			mailFooter: "Pie",
			mcpName: "No Vale",
		} as unknown as BrandParts;
		const answer = await host.brand.set(garbage);
		expect(answer.applied).toBe(true);
		expect([...answer.ignored].sort()).toEqual([
			"css",
			"mail",
			"mailFooter",
			"mcpName",
		]);
		// Each one stays as it was: the sample's.
		expect((await w.css()).endsWith("/* sample */\n")).toBe(true);
		expect((await w.testMail()).subject).toBe("Sample: test");
		expect(w.t.extensions.mcpName()).toBe("sample");
		expect(w.t.extensions.status().state).toBe("active");
	});

	it("is read once: changing the object afterwards changes nothing", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		const parts: BrandParts = { appName: "One" };
		await host.brand.set(parts);
		parts.appName = "Two";
		expect((await w.instance()).branding.appName).toBe("One");
	});

	it("a brand that is not an object is refused, and nothing changes", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		for (const parts of [null, "Acme", 7])
			await expect(
				host.brand.set(parts as unknown as BrandParts),
			).rejects.toThrow(/object/);
		expect((await w.instance()).branding.appName).toBe("Sample");
	});
});

describe("host.brand.set with hostile parts keeps a working brand", () => {
	it.each([
		{
			name: "a line break in the name",
			parts: { appName: "Acme\nOther" } as BrandParts,
			ignored: ["appName"],
		},
		{
			name: "CSS over 256 KB",
			parts: {
				css: async () => `a{}/*${"x".repeat(256 * 1024)}*/`,
			} as BrandParts,
			ignored: [],
		},
		{
			name: "a mail template that throws",
			parts: {
				mail: async () => {
					throw new Error("broken inside");
				},
			} as BrandParts,
			ignored: [],
		},
	])(
		"$name: set answers, the page and the mail still work",
		async ({ parts, ignored }) => {
			const w = await world();
			const host = w.hostOf(await w.activate());
			const base = await w.css();
			expect(await host.brand.set(parts)).toEqual({ applied: true, ignored });
			expect(w.t.extensions.status().state).toBe("active");
			// The name is never broken, the CSS is the theme's or the module's (never cut), a mail goes out.
			const { appName } = (await w.instance()).branding;
			expect(appName).not.toContain("\n");
			const css = await w.css();
			expect(css.length).toBeLessThanOrEqual(base.length + 256 * 1024);
			const mail = await w.testMail();
			expect(mail.text).toContain("Hello");
			expect(mail.html).toContain("Hello");
		},
	);
});

describe("host.brand.set and the activation it belongs to", () => {
	it("once deactivated it changes nothing: Pulso's brand stays", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		await w.t.extensions.deactivate();
		const from = w.t.ctx.published.length;
		expect(await host.brand.set({ appName: "Acme" })).toEqual({
			applied: false,
			ignored: [],
		});
		expect((await w.instance()).branding).toEqual(COMMUNITY);
		expect(w.t.ctx.hooks.brand).toBeNull();
		expect(w.themes(from)).toEqual([]);
	});

	it("from setup it changes nothing: the activation is not plugged in yet", async () => {
		const w = await world();
		let answer: unknown = null;
		const ext = sampleExtension();
		const setup = ext.setup.bind(ext);
		ext.setup = async (host) => {
			answer = await host.brand.set({ appName: "Temprano" });
			return setup(host);
		};
		expect((await w.t.extensions.activate(ext)).state).toBe("active");
		expect(answer).toEqual({ applied: false, ignored: [] });
		expect((await w.instance()).branding.appName).toBe("Sample");
	});

	it("from start it applies: the module is already active", async () => {
		const w = await world();
		const holder: { host: HostApi | null } = { host: null };
		const ext = sampleExtension({
			parts: {
				start: async () => {
					await holder.host?.brand.set({ appName: "Arrancado" });
				},
			},
		});
		const setup = ext.setup.bind(ext);
		ext.setup = async (host) => {
			holder.host = host;
			return setup(host);
		};
		expect((await w.t.extensions.activate(ext)).state).toBe("active");
		expect((await w.instance()).branding.appName).toBe("Arrancado");
	});

	it("in a replacement, the old one's set after the swap leaves the new one's brand", async () => {
		const w = await world();
		const old = w.hostOf(await w.activate({ id: "one" }));
		const started = deferred();
		const release = deferred();
		const next = sampleExtension({
			id: "two",
			parts: {
				brand: { appName: "Two", mcpName: "two" },
				start: async () => {
					started.resolve();
					await release.promise;
				},
			},
		});
		const activating = w.t.extensions.activate(next);
		await started.promise;
		// Swapped in, still starting: the old one is out.
		expect(
			await old.brand.set({ appName: "One again", mcpName: "one" }),
		).toEqual({ applied: false, ignored: [] });
		release.resolve();
		expect((await activating).state).toBe("active");
		expect(await old.brand.set({ appName: "One thrice" })).toMatchObject({
			applied: false,
		});
		expect((await w.instance()).branding).toMatchObject({
			appName: "Two",
			mcpName: "two",
		});
		expect(w.t.ctx.hooks.brand?.appName).toBe("Two");
		expect(w.t.extensions.mcpName()).toBe("two");
	});

	it("swapped out between its check and its transaction: applied false, and nothing listed as ignored", async () => {
		const w = await world();
		const stopping = deferred();
		const letStop = deferred();
		const old = w.hostOf(
			await w.activate({
				id: "one",
				parts: {
					stop: async () => {
						stopping.resolve();
						await letStop.promise;
					},
				},
			}),
		);
		const activating = w.t.extensions.activate(
			sampleExtension({ id: "two", parts: { brand: { appName: "Two" } } }),
		);
		// The old one is stopping (still plugged in); hold the queue, then let the swap line up in it.
		await stopping.promise;
		const hold = deferred();
		const held = runTx(w.t.ctx, () => hold.promise);
		letStop.resolve();
		await new Promise((r) => setTimeout(r, 0));
		// Checked while still plugged in (its bidi name is ignored), applied after the swap: too late.
		const answer = old.brand.set({ appName: "a\u202eb" });
		hold.resolve();
		await held;
		expect(await answer).toEqual({ applied: false, ignored: [] });
		expect((await activating).state).toBe("active");
		expect((await w.instance()).branding.appName).toBe("Two");
	});

	it("rejects at once inside a transaction", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		const inside = runTx(w.t.ctx, async () => {
			await host.brand.set({ appName: "Inside" });
		});
		const outcome = await within(
			inside.then(
				() => "resolved",
				(e: unknown) => (e instanceof Error ? e.message : String(e)),
			),
			1_000,
		);
		expect(outcome).toMatch(/transaction/);
		expect((await w.instance()).branding.appName).toBe("Sample");
	});
});

describe("host.brand.set tells open tabs", () => {
	it("one theme per workspace, with the current theme version, after the commit", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		const other = await createWorkspace(w.t.ctx, w.admin, {
			name: "Other space",
		});
		const { version } = await getInstanceTheme(w.t.ctx);
		// When each batch goes out: with no transaction open, and the brand already in.
		const seen: Array<{ inTx: boolean; appName: string }> = [];
		const bus = w.t.ctx.bus;
		const publish = bus.publish.bind(bus);
		w.t.ctx.bus = {
			publish: (items) => {
				if (items.some((i) => i.event.type === "theme"))
					seen.push({
						inTx: w.t.ctx.txScope?.current() !== undefined,
						appName: w.t.extensions.published().branding.appName,
					});
				publish(items);
			},
		};
		const from = w.t.ctx.published.length;
		await host.brand.set({ appName: "Acme" });
		const events = w.themes(from);
		expect(events.map((e) => e.workspaceId).sort()).toEqual(
			[w.ws.id, other.id].sort(),
		);
		expect(events.every((e) => e.version === version)).toBe(true);
		expect(seen).toEqual([{ inTx: false, appName: "Acme" }]);
		// The version is not bumped: the theme itself did not change.
		expect((await getInstanceTheme(w.t.ctx)).version).toBe(version);
	});

	it("a commit that fails changes nothing and tells nobody", async () => {
		const w = await world();
		const host = w.hostOf(await w.activate());
		const db = w.t.ctx.db;
		const original = db.transaction;
		db.transaction = (async (...args: Parameters<typeof original>) => {
			await original.apply(db, args);
			throw new Error("the commit failed on purpose");
		}) as typeof original;
		const from = w.t.ctx.published.length;
		const hooks = w.t.ctx.hooks.brand;
		try {
			await expect(host.brand.set({ appName: "Acme" })).rejects.toThrow(
				"on purpose",
			);
		} finally {
			db.transaction = original;
		}
		expect(w.themes(from)).toEqual([]);
		expect(w.t.ctx.hooks.brand).toBe(hooks);
		expect((await w.instance()).branding.appName).toBe("Sample");
		expect(w.t.extensions.mcpName()).toBe("sample");
	});
});
