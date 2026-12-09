// Signed module files for the tests of the license manager, the backups and
// the built process: a self-contained ESM whose default export is the
// extension. Production code never imports this file.
import { packTestModule, type TestSigner } from "./testing";

export type TestModuleOptions = {
	id?: string;
	version?: string;
	publishedAt?: string;
	ocicat?: string;
	/** Says no to `project.write` for this person. */
	denyWriteFor?: string;
	/** `setup` waits this long first (ms); `"hang"` never ends. */
	setupDelay?: number | "hang";
	/** Its `setup` throws. */
	setupThrows?: boolean;
	/** Its `start` throws. */
	startThrows?: boolean;
	/** Its table, created by its one migration (both dialects). */
	table?: boolean;
	/** With `table`, a second migration (`ext_<id>_more`): what an older version does not know. */
	more?: boolean;
	/** Extra files and the manifest's web entry. */
	files?: Record<string, string>;
	web?: string;
};

/**
 * The server file of a test module: it writes `[ext:<id>] mark <what>` lines
 * through `host.log.info` (on stdout in a real process) at each call, serves
 * `GET /hello` and, with `table`, migrates `ext_<id>_kept`.
 */
export function testModuleSource(o: TestModuleOptions = {}): string {
	const id = o.id ?? "sample";
	const version = o.version ?? "1.0.0";
	const table = `ext_${id}_kept`;
	const migration = (instant: string) =>
		JSON.stringify([
			{
				tag: "0000_kept",
				sql: `CREATE TABLE ${table} (id text PRIMARY KEY NOT NULL, at ${instant} NOT NULL)`,
			},
			...(o.more
				? [{ tag: "0001_more", sql: `CREATE TABLE ext_${id}_more (id text)` }]
				: []),
		]);
	const delay =
		o.setupDelay === "hang"
			? "await new Promise(() => {});"
			: o.setupDelay
				? `await new Promise((r) => setTimeout(r, ${o.setupDelay}));`
				: "";
	return `
export default {
	id: ${JSON.stringify(id)},
	version: ${JSON.stringify(version)},
	apiVersion: 1,
	async setup(host) {
		const mark = (what) => host.log.info("mark " + what);
		mark("setup");
		${o.setupThrows ? 'throw new Error("setup failed on purpose");' : ""}
		${delay}
		const deny = ${JSON.stringify(o.denyWriteFor ?? null)};
		return {
			${o.table ? `migrations: { sqlite: ${migration("integer")}, postgres: ${migration("bigint")} },` : ""}
			policy: async (q, next) =>
				deny && q.action === "project.write" && q.actor?.kind === "user" && q.actor.userId === deny
					? false
					: next(),
			routes: new host.lib.Hono().get("/hello", (c) =>
				c.json({ id: ${JSON.stringify(id)}, version: ${JSON.stringify(version)} }),
			),
			async start() {
				mark("start");
				${o.startThrows ? 'throw new Error("start failed on purpose");' : ""}
			},
			async stop() { mark("stop"); },
			async dispose() { mark("dispose"); },
		};
	},
};
`;
}

/** A signed `.ocicatmod` with `testModuleSource(o)` as its server file. */
export function testModuleFile(signer: TestSigner, o: TestModuleOptions = {}) {
	return packTestModule(signer, {
		files: { "server.mjs": testModuleSource(o), ...o.files },
		manifest: {
			id: o.id ?? "sample",
			version: o.version ?? "1.0.0",
			publishedAt: o.publishedAt ?? "2026-11-01",
			ocicat: o.ocicat ?? "0.0",
			...(o.web ? { web: o.web } : {}),
		},
	});
}
