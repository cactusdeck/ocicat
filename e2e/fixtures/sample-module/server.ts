// The server half of the license e2e's sample module: one self-contained ESM
// whose default export is the extension (docs/license.md). Nothing is
// imported at run time: everything shared comes through `host`, and the
// drizzle core is the one of the dialect Ocicat runs on. `e2e/license.mjs`
// compiles it with the version of each signed copy in `__SAMPLE_VERSION__`.
//
// It brings a table per dialect, a route (`/api/v1/ext/sample/notes`) for the
// installation's admins, an MCP tool (`sample_notes`) for whoever reads the
// token's workspace, and an Administration tab (web/main.tsx).
import type {
	ExtEnv,
	Extension,
	HostApi,
} from "../../../apps/server/src/extensions/types";

declare const __SAMPLE_VERSION__: string;

const ID = "sample";
const VERSION = __SAMPLE_VERSION__;
const TABLE = `ext_${ID}_notes`;
const READ = `ext.${ID}.read`;

const migration = (instant: "integer" | "bigint") => [
	{
		tag: "0000_notes",
		sql: `CREATE TABLE ${TABLE} (id text PRIMARY KEY NOT NULL, body text NOT NULL, created_at ${instant} NOT NULL)`,
	},
];

/** The notes table, built with the host's drizzle core of its dialect. */
function notesTable(host: HostApi) {
	if (host.dialect === "postgres") {
		const { pgTable, text, bigint } = host.lib.drizzle.pg;
		return pgTable(TABLE, {
			id: text("id").primaryKey(),
			body: text("body").notNull(),
			createdAt: bigint("created_at", { mode: "number" }).notNull(),
		});
	}
	const { sqliteTable, text, integer } = host.lib.drizzle.sqlite;
	return sqliteTable(TABLE, {
		id: text("id").primaryKey(),
		body: text("body").notNull(),
		createdAt: integer("created_at").notNull(),
	});
}

const sample: Extension = {
	id: ID,
	version: VERSION,
	apiVersion: 1,
	async setup(host) {
		const { z } = host.lib;
		// Both dialects' tables have the same columns: the same queries serve either.
		// biome-ignore lint/suspicious/noExplicitAny: a table of either dialect
		const notes: any = notesTable(host);
		const list = (): Promise<{ id: string; body: string }[]> =>
			// biome-ignore lint/suspicious/noExplicitAny: the database of either dialect
			(host.ctx.db as any)
				.select({ id: notes.id, body: notes.body })
				.from(notes)
				.orderBy(notes.createdAt, notes.id);
		const NoteInput = z.object({ body: z.string().trim().min(1).max(200) });
		const admin = (actor: ExtEnv["Bindings"]["actor"]) =>
			host.core.assertCan(host.ctx, actor, "instance.manage", {
				type: "instance",
			});

		const routes = new host.lib.Hono<ExtEnv>()
			.get("/notes", async (c) => {
				await admin(c.env.actor);
				return c.json({ version: VERSION, notes: await list() });
			})
			.post("/notes", async (c) => {
				await admin(c.env.actor);
				const { body } = NoteInput.parse(await c.req.json());
				const note = { id: host.ctx.newId(), body, createdAt: host.ctx.now() };
				await host.core.runTx(host.ctx, async (tx) => {
					// biome-ignore lint/suspicious/noExplicitAny: a transaction of either dialect
					await (tx as any).insert(notes).values(note);
				});
				return c.json({ id: note.id, body }, 201);
			});

		return {
			migrations: {
				sqlite: migration("integer"),
				postgres: migration("bigint"),
			},
			// Whoever reads a workspace may read the notes through a token of it.
			policy: async ({ ctx, actor, action, resource }, next) => {
				if (action !== READ) return next();
				if (resource.type === "instance") return false;
				return host.core.can(ctx, actor, "workspace.read", {
					type: "workspace",
					workspaceId: resource.workspaceId,
				});
			},
			tokenActions: { read: [READ] },
			routes,
			tools: [
				{
					name: "notes",
					description: "Lists the notes of the sample module.",
					input: z.object({}),
					write: false,
					async run(_input, call) {
						const allowed = await host.core.can(call.ctx, call.actor, READ, {
							type: "workspace",
							workspaceId: call.ws,
						});
						if (!allowed)
							return {
								content: [{ type: "text", text: "No permission." }],
								isError: true,
							};
						const all = await list();
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify({
										version: VERSION,
										notes: all.map((n) => n.body),
									}),
								},
							],
						};
					},
				},
			],
			async start() {
				host.log.info(`sample ${VERSION} active`);
			},
		};
	},
};

export default sample;
