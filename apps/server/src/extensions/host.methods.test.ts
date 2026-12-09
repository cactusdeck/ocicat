import { type Actor, runTx, schema } from "@cactusdeck/pulso-core";
import { InstanceDTO, PulsoError, PulsoJson } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { makeTestApp, SETUP_BODY } from "../testing/client";
import { deferred } from "../testing/shutdown";
import { bootWork } from "../testing/work";
import { type SampleOptions, sampleExtension } from "./testing/sampleExtension";
import type { HostApi, LoginMethod } from "./types";

// An extension's sign-in buttons can change while it runs
// (`host.auth.setLoginMethods`), checked like the ones `setup` returns, and the
// extension knows the installation's public address (`host.publicUrl`).

const EXT = "/api/v1/ext/sample";
const SAMPLE = {
	id: "sample",
	label: { es: "Entrar con Sample", en: "Sign in with Sample" },
	href: `${EXT}/login/start`,
};
const ACME: LoginMethod = {
	id: "acme",
	label: { es: "Entrar con Acme", en: "Sign in with Acme" },
	path: "/acme/start",
};
const ACME_PUBLISHED = {
	id: "acme",
	label: ACME.label,
	href: `${EXT}/acme/start`,
};

async function world(config: Parameters<typeof makeTestApp>[0] = {}) {
	const t = await makeTestApp(config);
	const anon = t.client({ origin: null });
	const instance = async () =>
		InstanceDTO.parse((await anon.get("/instance")).body);
	const pulsoJson = async () =>
		PulsoJson.parse((await anon.get("/.well-known/ocicat.json")).body);
	/** What both public documents say of the buttons, which must agree. */
	const buttons = async () => {
		const [a, b] = [(await instance()).auth.methods, (await pulsoJson()).auth];
		expect(b.methods).toEqual(a);
		return a;
	};
	let last: ReturnType<typeof sampleExtension> | null = null;
	const activate = async (options: SampleOptions = {}) => {
		const ext = sampleExtension(options);
		last = ext;
		expect((await t.extensions.activate(ext)).state).toBe("active");
		return ext.probe.host as HostApi;
	};
	const probe = () => {
		if (!last) throw new Error("nothing activated");
		return last.probe;
	};
	return { t, instance, buttons, activate, probe };
}

/** `n` valid buttons with ids `b0`, `b1`… */
const many = (n: number): LoginMethod[] =>
	Array.from({ length: n }, (_, i) => ({
		id: `b${i}`,
		label: { es: `Botón ${i}`, en: `Button ${i}` },
		path: `/b/${i}`,
	}));

describe("host.publicUrl", () => {
	it("is the installation's public address: an origin, no trailing slash", async () => {
		const w = await world();
		const host = await w.activate();
		expect(host.publicUrl).toBe(w.t.config.publicUrl);
		expect(new URL(host.publicUrl).origin).toBe(host.publicUrl);
		expect(host.publicUrl.endsWith("/")).toBe(false);
	});
});

describe("host.auth.sessionCookie", () => {
	it("names the cookie signIn sets: __Host-ocicat_session on https, ocicat_session on http", async () => {
		for (const [publicUrl, name] of [
			["https://pulso.test", "__Host-ocicat_session"],
			["http://localhost:3000", "ocicat_session"],
		] as const) {
			const w = await world({ publicUrl });
			const host = await w.activate();
			expect(host.auth.sessionCookie).toBe(name);
			const admin = w.t.client({ origin: publicUrl });
			const done = await admin.post<{ user: { id: string } }>(
				"/setup",
				SETUP_BODY,
			);
			const anon = w.t.client({ origin: null });
			const probe = w.probe();
			probe.signInAs = done.body.user.id;
			const res = await anon.get(`${EXT}/login/start`);
			expect(res.status).toBe(302);
			const set = res.res.headers.getSetCookie().map((l) => l.split("=", 1)[0]);
			expect(set).toEqual([name]);
		}
	});
});

describe("host.auth.setLoginMethods replaces the activation's buttons", () => {
	it("while active: /instance and ocicat.json serve the new ones, under the extension's routes", async () => {
		const w = await world();
		const host = await w.activate();
		expect(await w.buttons()).toEqual([SAMPLE]);

		expect(await host.auth.setLoginMethods([ACME])).toEqual({ applied: true });
		expect(await w.buttons()).toEqual([ACME_PUBLISHED]);

		// A path without its first slash, and only id, label and href published.
		const loose = {
			id: "other",
			label: { es: "Otro", en: "Other", fr: "Autre" },
			path: "other/start",
			extra: "no",
		};
		expect(
			await host.auth.setLoginMethods([loose as unknown as LoginMethod]),
		).toEqual({ applied: true });
		expect(await w.buttons()).toEqual([
			{
				id: "other",
				label: { es: "Otro", en: "Other" },
				href: `${EXT}/other/start`,
			},
		]);

		expect(await host.auth.setLoginMethods([])).toEqual({ applied: true });
		expect(await w.buttons()).toEqual([]);
	});

	it("from setup it changes nothing: the buttons are the ones setup returns", async () => {
		const w = await world();
		let answer: unknown = null;
		const ext = sampleExtension();
		const setup = ext.setup.bind(ext);
		ext.setup = async (host) => {
			answer = await host.auth.setLoginMethods([ACME]);
			return setup(host);
		};
		expect((await w.t.extensions.activate(ext)).state).toBe("active");
		expect(answer).toEqual({ applied: false });
		expect(await w.buttons()).toEqual([SAMPLE]);
	});

	it("from start it applies: the extension is already active", async () => {
		const w = await world();
		const holder: { host: HostApi | null } = { host: null };
		const ext = sampleExtension({
			parts: {
				start: async () => {
					await holder.host?.auth.setLoginMethods([ACME]);
				},
			},
		});
		const setup = ext.setup.bind(ext);
		ext.setup = async (host) => {
			holder.host = host;
			return setup(host);
		};
		expect((await w.t.extensions.activate(ext)).state).toBe("active");
		expect(await w.buttons()).toEqual([ACME_PUBLISHED]);
	});

	it("keeps a copy: changing the list it was given afterwards changes nothing", async () => {
		const w = await world();
		const host = await w.activate();
		const list = [{ ...ACME, label: { ...ACME.label } }];
		await host.auth.setLoginMethods(list);
		const [first] = list;
		if (first) {
			first.path = "//evil.example";
			first.label.es = "other";
		}
		list.push({ id: "evil", label: { es: "x", en: "x" }, path: "/x" });
		expect(await w.buttons()).toEqual([ACME_PUBLISHED]);
	});

	it("never touches what was published of the extension itself", async () => {
		const w = await world();
		const web = { entry: "main.js", asset: async () => null };
		const host = await w.activate({ parts: { web } });
		const before = (await w.instance()).extension;
		web.entry = "../../../evil.js";
		await host.auth.setLoginMethods([ACME]);
		await host.brand.set({ appName: "Acme" });
		expect((await w.instance()).extension).toEqual(before);
	});
});

describe("a list that fails the check is refused whole", () => {
	const label = { es: "Entrar", en: "Sign in" };
	const cases: [string, unknown][] = [
		["not a list", { id: "a", label, path: "/a" }],
		["51 buttons", many(51)],
		[
			"a repeated id",
			[
				{ id: "a", label, path: "/a" },
				{ id: "a", label, path: "/b" },
			],
		],
		["an id with capitals", [{ id: "Acme", label, path: "/a" }]],
		["an id with a space", [{ id: "a b", label, path: "/a" }]],
		["an id of 65 characters", [{ id: "a".repeat(65), label, path: "/a" }]],
		["an empty id", [{ id: "", label, path: "/a" }]],
		[
			"a label with a bidi override",
			[{ id: "a", label: { es: "Entrar\u202e", en: "Sign in" }, path: "/a" }],
		],
		[
			"a label with a zero-width space",
			[{ id: "a", label: { es: "Entrar", en: "Sign\u200bin" }, path: "/a" }],
		],
		[
			"a label of two lines",
			[{ id: "a", label: { es: "Entrar\ncon", en: "Sign in" }, path: "/a" }],
		],
		[
			"a label of 61 characters",
			[{ id: "a", label: { es: "Entrar", en: "x".repeat(61) }, path: "/a" }],
		],
		[
			"an empty label",
			[{ id: "a", label: { es: "", en: "Sign in" }, path: "/a" }],
		],
		[
			"a blank label",
			[{ id: "a", label: { es: "Entrar", en: "   " }, path: "/a" }],
		],
		[
			"a label missing a language",
			[{ id: "a", label: { es: "x" }, path: "/a" }],
		],
		["a path with a host", [{ id: "a", label, path: "//evil.example/x" }]],
		["a path with a query", [{ id: "a", label, path: "/start?next=/x" }]],
		["a path elsewhere", [{ id: "a", label, path: "https://evil.example/x" }]],
		["a path that climbs", [{ id: "a", label, path: "/../../auth/logout" }]],
		["an empty path", [{ id: "a", label, path: "/" }]],
		["a valid button next to a bad one", [ACME, { id: "b", label, path: "?" }]],
	];

	it.each(cases)(
		"%s: rejects, and the buttons stay as they were",
		async (_name, list) => {
			const w = await world();
			const host = await w.activate();
			await host.auth.setLoginMethods([ACME]);
			const refused = await host.auth
				.setLoginMethods(list as LoginMethod[])
				.then(
					() => null,
					(e: unknown) => e,
				);
			expect(refused).toBeInstanceOf(PulsoError);
			expect((refused as PulsoError).code).toBe("validation");
			expect(await w.buttons()).toEqual([ACME_PUBLISHED]);
		},
	);

	it("the 50 are counted on the list's own length, read once: an iterator or a length that grows publishes no more", async () => {
		const w = await world();
		const host = await w.activate();
		// A list that says it is empty but iterates 80 buttons.
		const iterating: LoginMethod[] = [];
		Object.defineProperty(iterating, Symbol.iterator, {
			value: function* () {
				yield* many(80);
			},
		});
		expect(await host.auth.setLoginMethods(iterating)).toEqual({
			applied: true,
		});
		expect(await w.buttons()).toEqual([]);
		// A list whose length is 0 when checked and 80 afterwards.
		const eighty = many(80);
		let reads = 0;
		const growing = new Proxy(eighty, {
			get(target, key, receiver) {
				if (key === "length") return reads++ === 0 ? 0 : target.length;
				return Reflect.get(target, key, receiver);
			},
		});
		expect(await host.auth.setLoginMethods(growing)).toEqual({
			applied: true,
		});
		expect(await w.buttons()).toEqual([]);
	});

	it("rejects from setup too, before asking whether it is plugged in", async () => {
		const w = await world();
		let refused = false;
		const ext = sampleExtension();
		const setup = ext.setup.bind(ext);
		ext.setup = async (host) => {
			refused = await host.auth.setLoginMethods(many(51)).then(
				() => false,
				() => true,
			);
			return setup(host);
		};
		expect((await w.t.extensions.activate(ext)).state).toBe("active");
		expect(refused).toBe(true);
		expect(await w.buttons()).toEqual([SAMPLE]);
	});

	it("50 buttons and labels of 60 characters are fine", async () => {
		const w = await world();
		const host = await w.activate();
		const fifty = many(50);
		const longest = {
			id: "a".repeat(64),
			label: { es: "é".repeat(60), en: "x".repeat(60) },
			path: "/a",
		};
		expect(
			await host.auth.setLoginMethods([...fifty.slice(1), longest]),
		).toEqual({
			applied: true,
		});
		expect((await w.buttons()).length).toBe(50);
	});
});

describe("the buttons setup returns pass the same check", () => {
	const label = { es: "Entrar", en: "Sign in" };
	const cases: [string, unknown][] = [
		["51 buttons", many(51)],
		["an id with capitals", [{ id: "Acme", label, path: "/a" }]],
		[
			"a label with a bidi override",
			[{ id: "a", label: { es: "a\u202eb", en: "Sign in" }, path: "/a" }],
		],
		[
			"a label of 61 characters",
			[{ id: "a", label: { es: "x".repeat(61), en: "Sign in" }, path: "/a" }],
		],
		["a path with a host", [{ id: "a", label, path: "//evil.example/x" }]],
	];

	it.each(cases)(
		"%s: the activation fails and no button is served",
		async (_name, loginMethods) => {
			const w = await world();
			const status = await w.t.extensions.activate(
				sampleExtension({ parts: { loginMethods } }),
			);
			expect(status).toMatchObject({
				state: "failed",
				message: expect.stringContaining("loginMethods:"),
			});
			expect(await w.buttons()).toEqual([]);
		},
	);

	it("50 of them, with labels of 60 characters, activate", async () => {
		const w = await world();
		const loginMethods = many(50).map((m) => ({
			...m,
			label: { es: "e".repeat(60), en: m.label.en },
		}));
		await w.activate({ parts: { loginMethods } });
		expect((await w.buttons()).length).toBe(50);
	});
});

describe("the buttons and the rest of the activation", () => {
	it("host.brand.set afterwards keeps them, and they keep the brand", async () => {
		const w = await world();
		const host = await w.activate();
		await host.auth.setLoginMethods([ACME]);
		expect(await host.brand.set({ appName: "Acme" })).toEqual({
			applied: true,
			ignored: [],
		});
		expect(await w.buttons()).toEqual([ACME_PUBLISHED]);
		expect((await w.instance()).branding.appName).toBe("Acme");

		await host.auth.setLoginMethods([]);
		expect((await w.instance()).branding.appName).toBe("Acme");
		expect(await w.buttons()).toEqual([]);
	});

	it("a change while host.brand.set waits for its transaction is kept by it", async () => {
		const w = await world();
		const host = await w.activate();
		const hold = deferred();
		const held = runTx(w.t.ctx, () => hold.promise);
		const branding = host.brand.set({ appName: "Acme" });
		await new Promise((r) => setTimeout(r, 0));
		expect(await host.auth.setLoginMethods([ACME])).toEqual({ applied: true });
		hold.resolve();
		await held;
		expect((await branding).applied).toBe(true);
		expect(await w.buttons()).toEqual([ACME_PUBLISHED]);
		expect((await w.instance()).branding.appName).toBe("Acme");
	});

	it("a replacement starts with the new extension's own; the old one's call changes nothing", async () => {
		const w = await world();
		const old = await w.activate({ id: "one" });
		await old.auth.setLoginMethods([ACME]);
		const started = deferred();
		const release = deferred();
		const next = sampleExtension({
			id: "two",
			parts: {
				loginMethods: [{ id: "two", label: SAMPLE.label, path: "/two" }],
				start: async () => {
					started.resolve();
					await release.promise;
				},
			},
		});
		const activating = w.t.extensions.activate(next);
		await started.promise;
		const two = { id: "two", label: SAMPLE.label, href: "/api/v1/ext/two/two" };
		// Swapped in, still starting: the old one is out.
		expect(await w.buttons()).toEqual([two]);
		expect(await old.auth.setLoginMethods([ACME])).toEqual({ applied: false });
		release.resolve();
		expect((await activating).state).toBe("active");
		expect(await old.auth.setLoginMethods([])).toEqual({ applied: false });
		expect(await w.buttons()).toEqual([two]);
	});

	it("deactivated: no buttons, and a later call changes nothing", async () => {
		const w = await world();
		const host = await w.activate();
		await host.auth.setLoginMethods([ACME]);
		await w.t.extensions.deactivate();
		expect(await w.buttons()).toEqual([]);
		expect(await host.auth.setLoginMethods([ACME])).toEqual({ applied: false });
		expect(await w.buttons()).toEqual([]);
		expect((await w.instance()).extension).toBeNull();
	});

	it("activated again, the extension starts with the buttons setup returns", async () => {
		const w = await world();
		const first = await w.activate();
		await first.auth.setLoginMethods([ACME]);
		await w.t.extensions.deactivate();
		await w.activate();
		expect(await w.buttons()).toEqual([SAMPLE]);
	});
});

describe("host.mcp.run: a refusal of the host, in the asker's language", () => {
	/** The extension active, and its admin asking in `locale`. */
	async function asking(locale: "es" | "en") {
		const w = await bootWork();
		const ext = sampleExtension();
		expect((await w.t.extensions.activate(ext)).state).toBe("active");
		await w.t.ctx.db
			.update(schema.users)
			.set({ locale })
			.where(eq(schema.users.id, w.admin.userId));
		const run = async () => {
			const reply = await (ext.probe.host as HostApi).mcp.run(
				"list_projects",
				{},
				w.admin as Actor,
			);
			expect(reply.isError).toBe(true);
			return reply.content[0]?.text;
		};
		return { w, run };
	}

	it.each([
		["en", "Pulso is shutting down: the tool did not run."],
		["es", "Pulso se está cerrando: la herramienta no se ejecutó."],
	] as const)("during a shutdown (%s)", async (locale, said) => {
		const { w, run } = await asking(locale);
		w.t.extensions.drain();
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
		try {
			expect(await run()).toBe(said);
		} finally {
			clock.mockRestore();
			await w.t.extensions.deactivate();
		}
	});

	it.each([
		["en", "The extension is not active: the tool did not run."],
		["es", "La extensión no está activa: la herramienta no se ejecutó."],
	] as const)("once it is inactive (%s)", async (locale, said) => {
		const { w, run } = await asking(locale);
		await w.t.extensions.deactivate();
		expect(await run()).toBe(said);
	});
});
