import { describe, expect, it } from "vitest";
import { makeTestApp } from "../testing/client";
import { bootWork } from "../testing/work";
import { detailOf, loadModule, webType } from "./loader";
import { verifyModule } from "./moduleFile";
import { makeTestKeys, packTestModule } from "./testing";

const keys = makeTestKeys();

/** A module's server file: a self-contained ESM whose default export is the extension. */
const serverFile = (
	over: {
		id?: string;
		version?: string;
		apiVersion?: number;
		web?: boolean;
	} = {},
) => `
let setups = 0;
export default {
	id: ${JSON.stringify(over.id ?? "sample")},
	version: ${JSON.stringify(over.version ?? "1.0.0")},
	apiVersion: ${over.apiVersion ?? 1},
	async setup(host) {
		setups++;
		const routes = new host.lib.Hono().get("/setups", (c) => c.json({ setups }));
		return {
			routes,
			${over.web ? `web: { entry: "own.js", async asset() { return { body: new TextEncoder().encode("own"), type: "text/javascript" }; } },` : ""}
		};
	},
};
`;

function verified(
	files: Record<string, string | Uint8Array>,
	manifest: Record<string, unknown> = {},
) {
	const result = verifyModule(
		packTestModule(keys.module, { files, manifest }),
		keys.trusted,
	);
	if (!result.ok) throw new Error(`not verified: ${result.problem}`);
	return result;
}

describe("loadModule", { timeout: 30_000 }, () => {
	it("imports the default export from memory and hands it over with the build", async () => {
		const module = verified({ "server.mjs": serverFile() });
		const loaded = await loadModule(module);
		if (!loaded.ok) throw new Error(loaded.detail.es);
		expect(loaded.ext).toMatchObject({
			id: "sample",
			version: "1.0.0",
			apiVersion: 1,
			build: module.build,
		});
		const t = await makeTestApp({}, { extension: loaded.ext });
		expect(t.extensions.status()).toMatchObject({
			state: "active",
			id: "sample",
		});
	});

	it.each([
		["another id", { id: "other" }],
		["another version", { version: "1.0.1" }],
		["another contract", { apiVersion: 2 }],
	])("%s than the manifest: load_failed, saying both", async (_why, over) => {
		const loaded = await loadModule(
			verified({ "server.mjs": serverFile(over) }),
		);
		expect(loaded).toMatchObject({ ok: false, problem: "load_failed" });
		if (loaded.ok) return;
		expect(loaded.detail.es).toContain("manifiesto");
	});

	it.each([
		["a syntax error", "export default {"],
		["a bare import", 'import "hono";\nexport default {};'],
		["no default export", "export const x = 1;"],
		["a default that is not an extension", "export default 42;"],
		["a module that throws as it loads", 'throw new Error("while loading");'],
	])("%s: load_failed with a reason of one line", async (_why, code) => {
		const loaded = await loadModule(verified({ "server.mjs": code }));
		expect(loaded).toMatchObject({ ok: false, problem: "load_failed" });
		if (loaded.ok) return;
		expect(loaded.detail.es.length).toBeGreaterThan(0);
		expect(loaded.detail.es.length).toBeLessThanOrEqual(300);
		expect(loaded.detail.es).not.toMatch(/\n/);
	});

	it("serves the chunk from the signed files under the web folder, with their type; never the server file", async () => {
		const css = "a{color:red}";
		const module = verified(
			{
				"server.mjs": serverFile({ web: true }),
				"web/main.js": "export default 1;",
				"web/app.css": css,
				"web/data.bin": "x",
				"other.js": "export default 2;",
			},
			{ web: "web/main.js" },
		);
		const loaded = await loadModule(module);
		if (!loaded.ok) throw new Error(loaded.detail.es);
		const t = await makeTestApp({}, { extension: loaded.ext });
		const parts = t.extensions.active()?.parts;
		expect(parts?.web?.entry).toBe("main.js");
		const asset = parts?.web?.asset.bind(parts.web);
		expect(await asset?.("main.js")).toEqual({
			body: module.files.get("web/main.js"),
			type: "text/javascript; charset=utf-8",
		});
		expect((await asset?.("app.css"))?.type).toBe("text/css; charset=utf-8");
		// Unknown extension, outside the folder, the server file, case changed.
		expect(await asset?.("data.bin")).toBeNull();
		expect(await asset?.("../other.js")).toBeNull();
		expect(await asset?.("../server.mjs")).toBeNull();
		expect(await asset?.("MAIN.js")).toBeNull();
		// The module's own `web` is ignored, with a warning.
		expect(t.ctx.warnings.join("\n")).toContain("ignoring web from setup");
	});

	it("over HTTP: the chunk is downloaded with its type by a session; the server file is a 404 (C11)", async () => {
		const module = verified(
			{
				"server.mjs": serverFile(),
				"web/main.js": "export default 1;",
				"web/app.css": "a{}",
			},
			{ web: "web/main.js" },
		);
		const loaded = await loadModule(module);
		if (!loaded.ok) throw new Error(loaded.detail.es);
		const w = await bootWork({}, { extension: loaded.ext });
		const entry = w.t.extensions.published().extension?.web ?? "";
		expect(entry).toMatch(/^\/ext\/sample\/[0-9a-f]{12}\/main\.js$/);
		const base = entry.slice(0, -"main.js".length);
		const js = await w.ana.get(entry);
		expect(js.status).toBe(200);
		expect(js.res.headers.get("content-type")).toBe(
			"text/javascript; charset=utf-8",
		);
		const css = await w.ana.get(`${base}app.css`);
		expect(css.res.headers.get("content-type")).toBe("text/css; charset=utf-8");
		expect((await w.ana.get(`${base}../server.mjs`)).status).toBe(404);
		expect((await w.ana.get(`${base}server.mjs`)).status).toBe(404);
		// Nobody signed in: nothing.
		expect((await w.t.client().get(entry)).status).toBe(404);
	});

	it("pieces that are a class instance keep their prototype and private state (ronda 1)", async () => {
		const source = `
class Parts {
	#marks = [];
	async start() { this.#marks.push("start"); globalThis.__ocicatClassMarks = this.#marks; }
	async stop() { this.#marks.push("stop"); }
}
export default {
	id: "sample",
	version: "1.0.0",
	apiVersion: 1,
	async setup() { return new Parts(); },
};
`;
		for (const manifest of [{}, { web: "web/main.js" }]) {
			const loaded = await loadModule(
				verified(
					{ "server.mjs": source, "web/main.js": "export default 1;" },
					manifest,
				),
			);
			if (!loaded.ok) throw new Error(loaded.detail.es);
			const t = await makeTestApp({}, { extension: loaded.ext });
			await t.extensions.deactivate();
			const marks = (globalThis as { __ocicatClassMarks?: string[] })
				.__ocicatClassMarks;
			expect(marks).toEqual(["start", "stop"]);
			delete (globalThis as { __ocicatClassMarks?: unknown })
				.__ocicatClassMarks;
		}
	});

	it("a chunk at the root never serves the server file", async () => {
		const loaded = await loadModule(
			verified(
				{ "server.mjs": serverFile(), "main.js": "export default 1;" },
				{ web: "main.js" },
			),
		);
		if (!loaded.ok) throw new Error(loaded.detail.es);
		const t = await makeTestApp({}, { extension: loaded.ext });
		const web = t.extensions.active()?.parts.web;
		expect(await web?.asset("main.js")).not.toBeNull();
		expect(await web?.asset("server.mjs")).toBeNull();
	});

	it("without manifest.web there is no chunk, whatever setup returns", async () => {
		const loaded = await loadModule(
			verified({ "server.mjs": serverFile({ web: true }) }),
		);
		if (!loaded.ok) throw new Error(loaded.detail.es);
		const t = await makeTestApp({}, { extension: loaded.ext });
		expect(t.extensions.active()?.parts.web).toBeUndefined();
		expect(t.extensions.published().extension?.web).toBeNull();
	});

	it("webType and detailOf", () => {
		expect(webType("a/b.mjs")).toBe("text/javascript; charset=utf-8");
		expect(webType("a.woff2")).toBe("font/woff2");
		expect(webType("a.html")).toBeNull();
		expect(webType("a.d/b")).toBeNull();
		expect(detailOf("one\n  two")).toBe("one two");
		expect(detailOf("x".repeat(400))).toHaveLength(300);
	});
});
