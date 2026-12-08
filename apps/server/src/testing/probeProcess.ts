import { createComment, runTx } from "@cactusdeck/pulso-core";
import * as realDb from "../db";
import * as realHost from "../extensions/host";
import type { ExtEnv, Extension, HostApi } from "../extensions/types";

// Swapped in for `./db` and `./extensions/host` when a test builds `main.ts` (they are `boot.ts`'s imports)
// into a process of its own (see `shutdownProcess.test.ts`): the same server,
// with one probe extension activated and a line on stdout for each thing the
// test waits for. Never part of the real bundle.

export * from "../db";
export * from "../extensions/host";

const say = (line: string) => console.log(`probe ${line}`);
const never = () => new Promise<never>(() => {});
/** A wait that keeps nothing alive: an ordinary loop's sleep. */
const nap = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
const has = (what: string) =>
	(process.env.PULSO_PROBE ?? "").split(",").includes(what);

function probe(): Extension {
	return {
		id: "probe",
		version: "1.0.0",
		apiVersion: 1,
		async setup(host: HostApi) {
			let slowReads = false;
			let listening: "hang" | "write" | "run" | null = null;
			const routes = new host.lib.Hono<ExtEnv>()
				.get("/hung", () => {
					say("hung:in");
					return never();
				})
				// Creates a task as the caller: the listener then gets its event.
				.post("/task", async (c) => {
					const actor = c.env.actor;
					if (!actor) return c.body(null, 401);
					listening = c.req.query("listener") as typeof listening;
					const task = await host.core.createTask(host.ctx, actor, {
						projectId: c.req.query("project") ?? "",
						title: "Probe",
					});
					return c.json({ ref: task.ref });
				})
				// Runs a comment through `host.mcp.run` 4.7 s in, as the caller.
				.post("/late", async (c) => {
					const actor = c.env.actor;
					if (!actor) return c.body(null, 401);
					say("late:in");
					await nap(4_700);
					slowReads = true;
					const reply = await host.mcp.run(
						"add_comment",
						{ issue: c.req.query("issue"), body: "late" },
						actor,
					);
					say(`late:${reply.isError ? "refused" : "done"}`);
					return c.json({ refused: reply.isError === true });
				});
			return {
				routes,
				bearerRules: [
					["GET", "/hung"],
					["POST", "/task"],
					["POST", "/late"],
				],
				// Nobody comments through the probe; reads may be slow on request.
				policy: async ({ action }, next) => {
					if (action === "project.comment") return false;
					if (action === "project.read" && slowReads) await nap(600);
					return next();
				},
				hooks: {
					afterCommit: [
						async (e) => {
							if (e.kind !== "task" || !listening) return;
							const what = listening;
							listening = null;
							const taskId = e.entries[0]?.taskId ?? "";
							say(`listener:in:${what}`);
							if (what === "hang") return never();
							await nap(700);
							if (what === "write") {
								const wrote = await createComment(host.ctx, e.actor, taskId, {
									body: "from the listener",
								}).then(
									() => "wrote",
									() => "refused",
								);
								say(`listener:${wrote}`);
								return;
							}
							// Its own transaction and a tool, both while shutdown waits for it.
							await runTx(host.ctx, async () => {});
							const reply = await host.mcp.run("list_projects", {}, e.actor);
							say(`listener:run:${reply.isError ? "refused" : "done"}`);
						},
					],
				},
				async stop() {
					say("stop:in");
					if (has("stop-hangs")) return never();
					if (has("stop-7s")) await nap(7_000);
					if (has("stop-1500")) await nap(1_500);
					say("stop:out");
				},
				async dispose() {
					say("dispose:in");
					if (has("dispose-hangs")) return never();
					if (has("dispose-1200")) await nap(1_200);
					say("dispose:out");
				},
			};
		},
	};
}

export function createExtensionHost(
	deps: realHost.ExtensionHostDeps,
): realHost.ExtensionHost {
	const host = realHost.createExtensionHost(deps);
	setTimeout(() => {
		void host.activate(probe()).then((status) => say(`module:${status.state}`));
	}, 0);
	return host;
}

export async function openDatabase(
	...args: Parameters<typeof realDb.openDatabase>
): Promise<realDb.OpenedDatabase> {
	const opened = await realDb.openDatabase(...args);
	return {
		...opened,
		async close() {
			await opened.close();
			say("database:closed");
		},
	};
}
