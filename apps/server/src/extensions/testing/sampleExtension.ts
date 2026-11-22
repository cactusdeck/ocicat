import type { Dialect, Migration } from "@cactusdeck/pulso-core";
import type { ExtEnv, Extension, ExtensionParts, HostApi } from "../types";

// A neutral extension that brings one piece of every kind, for the host's
// tests (and later the HTTP, MCP, brand and web ones). It knows nothing of
// any real module.

const tableOf = (id: string) => `ext_${id.replaceAll("-", "_")}_notes`;

/** The first migration of the sample with id `id`. */
function notesMigration(id: string, dialect: Dialect): Migration {
	const table = tableOf(id);
	const instant = dialect === "sqlite" ? "integer" : "bigint";
	return {
		tag: "0000_notes",
		sql: `CREATE TABLE ${table} (id text PRIMARY KEY NOT NULL, task_id text, kind text NOT NULL, created_at ${instant} NOT NULL);\n--> statement-breakpoint\nCREATE INDEX ${table}_task ON ${table} (task_id);`,
	};
}

/** What the tests look at: every call the host made, in order. */
export type SampleProbe = {
	calls: string[];
	host: HostApi | null;
	started: boolean;
	/** Whom the sample's sign-in lets in (nobody until a test says so). */
	signInAs: string | null;
};

export type SampleOptions = {
	id?: string;
	version?: string;
	apiVersion?: number;
	/** Where to fail on purpose. */
	throwIn?: "setup" | "start" | "stop" | "dispose";
	/** Appended to the migrations of both dialects. */
	extraMigration?: Migration;
	/** Replaces pieces of what `setup` returns (garbage included). */
	parts?: Partial<Record<keyof ExtensionParts, unknown>>;
	/** Shared with other samples, to see the order across extensions. */
	calls?: string[];
};

export type SampleExtension = Extension & { probe: SampleProbe };

/** The drizzle table of a sample's notes, built with the given sqlite-core (the host's). */
export function notesTable(
	sqlite: HostApi["lib"]["drizzle"]["sqlite"],
	id = "sample",
) {
	const { sqliteTable, text, integer } = sqlite;
	return sqliteTable(tableOf(id), {
		id: text("id").primaryKey(),
		taskId: text("task_id"),
		kind: text("kind").notNull(),
		createdAt: integer("created_at").notNull(),
	});
}

export function sampleExtension(options: SampleOptions = {}): SampleExtension {
	const id = options.id ?? "sample";
	const probe: SampleProbe = {
		calls: options.calls ?? [],
		host: null,
		started: false,
		signInAs: null,
	};
	const note = (what: string) => probe.calls.push(`${id}:${what}`);
	const failIf = (where: SampleOptions["throwIn"]) => {
		if (options.throwIn === where)
			throw new Error(`${where} falló a propósito`);
	};
	const migrations = (dialect: Dialect) => [
		notesMigration(id, dialect),
		...(options.extraMigration ? [options.extraMigration] : []),
	];

	return {
		id,
		version: options.version ?? "1.0.0",
		apiVersion: options.apiVersion ?? 1,
		probe,
		async setup(host) {
			note("setup");
			probe.host = host;
			failIf("setup");
			const { z } = host.lib;
			const notes = notesTable(host.lib.drizzle.sqlite, id);
			const routes = new host.lib.Hono<ExtEnv>()
				.get("/hello", (c) => {
					const { actor } = c.env;
					return c.json({
						hello: id,
						userId: actor?.kind === "user" ? actor.userId : null,
					});
				})
				.get("/login/start", (c) =>
					host.auth.signIn(c, probe.signInAs ?? "", {
						next: c.req.query("next"),
					}),
				);
			const parts: ExtensionParts = {
				migrations: {
					sqlite: migrations("sqlite"),
					postgres: migrations("postgres"),
				},
				// Who reads the workspace may read the sample's notes.
				policy: async ({ ctx, actor, action, resource }, next) => {
					if (action !== `ext.${id}.read`) return next();
					if (resource.type === "instance") return false;
					return host.core.can(ctx, actor, "workspace.read", {
						type: "workspace",
						workspaceId: resource.workspaceId,
					});
				},
				hooks: {
					// Counts task events in its own table, with the caller's transaction.
					taskEvents: [
						async ({ ctx, tx, entries }) => {
							const rows = entries.flatMap((e) =>
								e.events.map((ev) => ({
									id: ctx.newId(),
									taskId: e.taskId,
									kind: ev.kind,
									createdAt: ctx.now(),
								})),
							);
							if (rows.length > 0) await tx.insert(notes).values(rows);
						},
					],
				},
				tokenActions: { read: [`ext.${id}.read`] },
				maintenance: [
					{
						name: "notas",
						run: async () => {
							const n = await host.ctx.db.select({ id: notes.id }).from(notes);
							return `${n.length} notas`;
						},
					},
				],
				async start() {
					note("start");
					failIf("start");
					probe.started = true;
				},
				async stop() {
					note("stop");
					probe.started = false;
					failIf("stop");
				},
				routes,
				bearerRules: [["GET", "/hello"]],
				loginMethods: [
					{
						id: "sample",
						label: { es: "Entrar con Sample", en: "Sign in with Sample" },
						path: "/login/start",
					},
				],
				web: {
					entry: "main.js",
					async asset(path) {
						if (path !== "main.js") return null;
						return {
							body: new TextEncoder().encode(
								"export default async function register() { return {}; }\n",
							),
							type: "text/javascript; charset=utf-8",
						};
					},
				},
				tools: [
					{
						name: "echo",
						description: "Devuelve el texto que recibe.",
						input: z.object({ text: z.string().max(200) }),
						write: false,
						async run(input, call) {
							await host.core.assertCan(
								call.ctx,
								call.actor,
								`ext.${id}.read`,
								{ type: "workspace", workspaceId: call.ws },
							);
							const { text } = input as { text: string };
							return { content: [{ type: "text", text }] };
						},
					},
					{
						name: "note",
						description: "Deja una nota como comentario de la tarea.",
						input: z.object({ taskId: z.string(), text: z.string().max(200) }),
						write: true,
						async run(input, call) {
							const { taskId, text } = input as {
								taskId: string;
								text: string;
							};
							const { id: note } = await host.core.createComment(
								call.ctx,
								call.actor,
								taskId,
								{ body: text },
							);
							return { content: [{ type: "text", text: note }] };
						},
					},
				],
				brand: {
					showPoweredBy: false,
					appName: "Sample",
					mcpName: "sample",
					css: async () => "/* sample */\n",
					mailFooter: (locale) =>
						locale === "es" ? "Enviado con Sample" : "Sent with Sample",
					// Every var of every template, escaped: they are text.
					async mail({ template, vars }) {
						const lines = Object.entries(vars).map(
							([name, value]) => `${name}: ${value}`,
						);
						return {
							subject: `Sample: ${template}`,
							html: lines
								.map((line) => `<p>${host.core.escapeHtml(line)}</p>`)
								.join(""),
							text: lines.join("\n"),
						};
					},
				},
				async dispose() {
					note("dispose");
					failIf("dispose");
				},
			};
			return { ...parts, ...(options.parts as Partial<ExtensionParts>) };
		},
	};
}
