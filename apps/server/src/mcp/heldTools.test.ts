import {
	type Actor,
	createTask,
	removeMember,
	revokeToken,
	schema,
	setProjectAccess,
	setUserDisabled,
	updateMember,
	updateWorkspace,
} from "@cactusdeck/pulso-core";
import { z } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	type SampleOptions,
	sampleExtension,
} from "../extensions/testing/sampleExtension";
import type { BeforeTool, ExtensionTool, HostApi } from "../extensions/types";
import { mintToken } from "../testing/bearer";
import { ask, bootMcp } from "../testing/mcp";
import type { ToolReply } from "./format";

// `host.mcp.run`: what beforeTool held, executed later as whoever asked.

type Held = { name: string; input: unknown; actor: Actor };

const said = (text: string): ToolReply => ({
	content: [{ type: "text", text }],
});
const textOf = (reply: ToolReply) => reply.content.map((c) => c.text).join("");
const HELD = "retenida";

/** An installation whose extension holds every call, keeping it as a queue would (as JSON). */
async function world(parts: SampleOptions["parts"] = {}) {
	const queue: string[] = [];
	const beforeTool: BeforeTool = async ({ name, input, call }) => {
		queue.push(JSON.stringify({ name, input, actor: call.actor }));
		return { proceed: false, reply: said(HELD) };
	};
	const ext = sampleExtension({ parts: { beforeTool, ...parts } });
	const r = await bootMcp({}, { extension: ext });
	const host = () => ext.probe.host as HostApi;
	const run = (held: Held, over: Partial<Held> = {}) =>
		host().mcp.run(
			over.name ?? held.name,
			"input" in over ? over.input : held.input,
			over.actor ?? held.actor,
		);
	/** Calls `name` as an agent and returns what the queue kept. */
	const hold = async (
		who: typeof r.ana,
		name: string,
		args: Record<string, unknown>,
		scope: "read" | "write" = "write",
		projectIds: string[] | null = null,
	) => {
		const token = await mintToken(who, r.ws.id, { scope, projectIds });
		const client = await r.connect(token.token);
		const res = await ask(client, name, args);
		expect(res.text).toBe(HELD);
		const held = JSON.parse(queue.at(-1) ?? "null") as Held;
		return { held, tokenId: token.id, client };
	};
	const task = (title = "Tarea", projectId = r.open.id) =>
		createTask(r.t.ctx, r.admin, { projectId, title });
	const state = async () => ({
		tasks: await r.t.ctx.db.select().from(schema.tasks),
		events: await r.t.ctx.db.select().from(schema.taskEvents),
		comments: await r.t.ctx.db.select().from(schema.comments),
	});
	/** An actor with a token like the held one, changed. */
	const forged = (held: Held, change: (a: never) => void): Held => {
		const copy = structuredClone(held);
		change(copy.actor as never);
		return copy;
	};
	return { ...r, ext, host, run, hold, task, state, forged, queue };
}

type TokenActor = Extract<Actor, { kind: "user" }> & {
	token: NonNullable<Extract<Actor, { kind: "user" }>["token"]>;
};
const COMMENT = { issue: "OPN-1", body: "Hecho" };

describe("host.mcp.run: the same result as a direct call", {
	timeout: 30_000,
}, () => {
	it("a held bulk_update leaves what the direct one leaves", async () => {
		const args = {
			issues: ["OPN-1", "OPN-2", "OPN-3"],
			changes: { priority: "high" },
		};
		const left = async (w: Awaited<ReturnType<typeof world>>) => {
			const { tasks, events } = await w.state();
			return {
				tasks: tasks.map((t) => [t.title, t.priority]).sort(),
				events: events
					.map((e) => [
						e.kind,
						e.data,
						e.via,
						e.clientName,
						e.tokenId !== null,
						e.agentSessionId !== null,
					])
					.sort(),
			};
		};
		const direct = await world({ beforeTool: undefined });
		for (const t of ["A", "B", "C"]) await direct.task(t);
		const token = await mintToken(direct.ana, direct.ws.id);
		const said = await ask(
			await direct.connect(token.token),
			"bulk_update",
			args,
		);
		expect(said.isError).toBe(false);

		const later = await world();
		for (const t of ["A", "B", "C"]) await later.task(t);
		const untouched = await left(later);
		const { held } = await later.hold(later.ana, "bulk_update", args);
		expect(await left(later)).toEqual(untouched);
		const reply = await later.run(held);
		expect(reply.isError).toBeUndefined();
		expect(textOf(reply)).toBe(said.text);
		expect(await left(later)).toEqual(await left(direct));
	});

	it("is not held again, nor counted for the call limit", async () => {
		const w = await world();
		await w.task();
		const { held } = await w.hold(w.ana, "add_comment", COMMENT);
		// More runs than a session may call in a minute.
		for (let i = 0; i < 65; i++)
			expect((await w.run(held)).isError).toBeUndefined();
		expect(w.queue).toHaveLength(1);
	});

	it("runs the extension's own tools too, validated the same", async () => {
		const w = await world();
		const t = await w.task();
		const { held } = await w.hold(w.ana, "sample_note", {
			taskId: t.id,
			text: "luego",
		});
		expect((await w.run(held)).isError).toBeUndefined();
		expect((await w.state()).comments.map((c) => c.body)).toEqual(["luego"]);
		const bad = await w.run(held, { input: { taskId: t.id } });
		expect(bad.isError).toBe(true);
		expect(textOf(bad)).toContain("Campo: text");
	});

	it("answers in the person's language, and an error as a direct call words it", async () => {
		const w = await world();
		const { held } = await w.hold(w.ana, "add_comment", COMMENT);
		const reply = await w.run(held);
		expect(reply.isError).toBe(true);
		expect(textOf(reply)).toContain("No encontramos la tarea");
	});

	it("a tool whose schema transforms takes back what was held", async () => {
		const got: unknown[] = [];
		const tools: ExtensionTool[] = [
			{
				name: "count",
				description: "Counts.",
				input: z.object({ n: z.string().transform(Number) }),
				write: false,
				run: async (input) => {
					got.push(input);
					return said("ok");
				},
			},
		];
		const w = await world({ tools });
		const { held } = await w.hold(w.ana, "sample_count", { n: "7" });
		expect((await w.run(held)).isError).toBeUndefined();
		expect(got).toEqual([{ n: 7 }]);
	});

	it("what the module's tool throws stays inside", async () => {
		const tools: ExtensionTool[] = [
			{
				name: "boom",
				description: "Fails.",
				input: z.object({}),
				write: false,
				run: async () => {
					throw new Error("clave-interna-del-modulo");
				},
			},
		];
		const w = await world({ tools });
		const { held } = await w.hold(w.ana, "sample_boom", {});
		const reply = await w.run(held);
		expect(reply.isError).toBe(true);
		expect(textOf(reply)).not.toContain("clave-interna");
	});
});

describe("host.mcp.run: a token's limits", { timeout: 30_000 }, () => {
	it("a read token never writes", async () => {
		const w = await world({ policy: async () => true });
		const t = await w.task();
		const { held } = await w.hold(w.ana, "list_projects", {}, "read");
		const before = await w.state();
		for (const over of [
			{ name: "add_comment", input: COMMENT },
			{ name: "sample_note", input: { taskId: t.id, text: "no" } },
		]) {
			const reply = await w.run(held, over);
			expect(reply.isError).toBe(true);
			expect(textOf(reply)).toContain("solo lectura");
		}
		expect(await w.state()).toEqual(before);
	});

	it("a token of some projects never reaches another, whatever the policy says", async () => {
		const w = await world({ policy: async () => true });
		await w.task();
		const { held } = await w.hold(w.ana, "add_comment", COMMENT, "write", [
			w.open.id,
		]);
		const before = await w.state();
		for (const over of [
			{ name: "add_comment", input: { issue: "SEC-1", body: "no" } },
			{ name: "sample_note", input: { taskId: w.secretTask.id, text: "no" } },
			{ name: "create_label", input: { name: "no" } },
		])
			expect((await w.run(held, over)).isError).toBe(true);
		expect(await w.state()).toEqual(before);
		expect(await w.t.ctx.db.select().from(schema.labels)).not.toContainEqual(
			expect.objectContaining({ name: "no" }),
		);
		expect((await w.run(held)).isError).toBeUndefined();
	});

	it("never administers", async () => {
		const tools: ExtensionTool[] = [
			{
				name: "admin",
				description: "Tries to administer.",
				input: z.object({}),
				write: true,
				run: async (_input, c) => {
					await updateWorkspace(c.ctx, c.actor, c.ws, { mcpAllowDelete: true });
					return said("administrado");
				},
			},
		];
		const w = await world({ policy: async () => true, tools });
		const { held } = await w.hold(w.ana, "sample_admin", {});
		expect((await w.run(held)).isError).toBe(true);
		const [ws] = await w.t.ctx.db.select().from(schema.workspaces);
		expect(ws?.mcpAllowDelete).toBeFalsy();
	});

	it("delete_issue follows the workspace's setting at that moment", async () => {
		const w = await world();
		await w.task();
		await updateWorkspace(w.t.ctx, w.admin, w.ws.id, { mcpAllowDelete: true });
		const { held } = await w.hold(w.ana, "delete_issue", { issue: "OPN-1" });
		await updateWorkspace(w.t.ctx, w.admin, w.ws.id, { mcpAllowDelete: false });
		const before = await w.state();
		const refused = await w.run(held);
		expect(refused.isError).toBe(true);
		expect(textOf(refused)).toContain("no permite borrar");
		expect(await w.state()).toEqual(before);
		await updateWorkspace(w.t.ctx, w.admin, w.ws.id, { mcpAllowDelete: true });
		expect((await w.run(held)).isError).toBeUndefined();
	});
});

describe("host.mcp.run: whoever asked, as of now", { timeout: 30_000 }, () => {
	/** Bea's held comment, run after `change`. */
	async function after(
		change: (
			w: Awaited<ReturnType<typeof world>>,
			tokenId: string,
		) => Promise<unknown>,
	) {
		const w = await world();
		await w.task();
		const { held, tokenId } = await w.hold(
			w.bea.client,
			"add_comment",
			COMMENT,
		);
		await change(w, tokenId);
		const before = await w.state();
		const reply = await w.run(held);
		expect(reply.isError).toBe(true);
		expect(await w.state()).toEqual(before);
		return textOf(reply);
	}

	it("a disabled user", async () => {
		const text = await after((w) =>
			setUserDisabled(w.t.ctx, w.admin, w.bea.user.id, true),
		);
		expect(text).toContain("Sin sesión válida");
	});

	it("a revoked token", async () => {
		const text = await after((w, id) =>
			revokeToken(
				w.t.ctx,
				{ kind: "user", userId: w.bea.user.id, via: "web", sessionId: "s" },
				id,
			),
		);
		expect(text).toContain("Sin sesión válida");
	});

	it("an expired token", async () => {
		const text = await after((w, id) =>
			w.t.ctx.db
				.update(schema.apiTokens)
				.set({ expiresAt: w.t.ctx.now() - 1 })
				.where(eq(schema.apiTokens.id, id)),
		);
		expect(text).toContain("Sin sesión válida");
	});

	it("someone who left the workspace", async () => {
		await after((w) => removeMember(w.t.ctx, w.admin, w.ws.id, w.bea.user.id));
	});

	it("a member made a guest", async () => {
		await after((w) =>
			updateMember(w.t.ctx, w.admin, w.ws.id, w.bea.user.id, {
				role: "guest",
			}),
		);
	});

	it("a project closed to them", async () => {
		await after((w) =>
			setProjectAccess(w.t.ctx, w.admin, w.open.id, {
				visibility: "restricted",
				teamIds: [],
				memberIds: [w.admin.userId],
			}),
		);
	});

	const forgeries: Array<
		[string, (a: TokenActor, w: Awaited<ReturnType<typeof world>>) => void]
	> = [
		["a wider scope", (a) => Object.assign(a.token, { scope: "write" })],
		["no project list", (a) => Object.assign(a.token, { projectIds: null })],
		[
			"another project list",
			(a, w) =>
				Object.assign(a.token, { projectIds: [w.open.id, w.secret.id] }),
		],
		[
			"another workspace",
			(a) => Object.assign(a.token, { workspaceId: "otro" }),
		],
		["another person", (a, w) => Object.assign(a, { userId: w.admin.userId })],
		["no token", (a) => Reflect.deleteProperty(a, "token")],
		[
			"a session instead of the token",
			(a) => {
				Reflect.deleteProperty(a, "token");
				Object.assign(a, { via: "web", sessionId: "s" });
			},
		],
		[
			"a token id that does not exist",
			(a) => Object.assign(a.token, { id: "x" }),
		],
		["a token id that is no text", (a) => Object.assign(a.token, { id: {} })],
		["no scope", (a) => Reflect.deleteProperty(a.token, "scope")],
		[
			"another token's agent session",
			(a) => Object.assign(a, { agentSessionId: "AAAAAAAA.mcp-robada" }),
		],
		[
			"an agent session that is no text",
			(a) => Object.assign(a, { agentSessionId: ["x"] }),
		],
	];
	it("a forged actor whose person does not exist is answered in English", async () => {
		const w = await world({ policy: async () => true });
		await w.task();
		const { held } = await w.hold(w.bea.client, "list_projects", {}, "read", [
			w.open.id,
		]);
		const bad = w.forged(held, (a) =>
			Object.assign(a as TokenActor, { userId: "nobody" }),
		);
		const reply = await w.run(bad);
		expect(reply.isError).toBe(true);
		expect(textOf(reply)).toContain("Not signed in");
	});

	it.each(forgeries)("a forged actor, %s", async (_what, forge) => {
		const w = await world({ policy: async () => true });
		await w.task();
		const { held } = await w.hold(w.bea.client, "list_projects", {}, "read", [
			w.open.id,
		]);
		const bad = w.forged(held, (a) => forge(a as TokenActor, w));
		const before = await w.state();
		for (const over of [{}, { name: "add_comment", input: COMMENT }]) {
			const reply = await w.run(bad, over);
			expect(reply.isError).toBe(true);
			expect(textOf(reply)).toContain("Sin sesión válida");
		}
		expect(await w.state()).toEqual(before);
	});

	it.each([
		["the system", { kind: "system" }],
		["nobody", null],
		["nothing", undefined],
		["a text", "ana"],
	])("%s is no actor", async (_what, actor) => {
		const w = await world();
		await w.task();
		const reply = await w
			.host()
			.mcp.run("add_comment", COMMENT, actor as unknown as Actor);
		expect(reply.isError).toBe(true);
		expect((await w.state()).comments).toEqual([]);
	});
});

describe("host.mcp.run: the arguments and the tool", {
	timeout: 30_000,
}, () => {
	it.each([
		["nothing", undefined],
		["null", null],
		["a text", "OPN-1"],
		["a missing field", { issue: "OPN-1" }],
		["a wrong type", { issue: "OPN-1", body: 7 }],
		["an empty body", { issue: "OPN-1", body: "  " }],
		["an unknown field", { ...COMMENT, as: "admin" }],
	])("arguments that fail the schema, %s", async (_what, input) => {
		const w = await world();
		await w.task();
		const { held } = await w.hold(w.ana, "add_comment", COMMENT);
		const reply = await w.run(held, { input });
		expect(reply.isError).toBe(true);
		expect(textOf(reply)).toContain("Valor no válido");
		expect((await w.state()).comments).toEqual([]);
	});

	it.each(["no_such", "toString", "__proto__", "sample_gone", ""])(
		"no tool is called «%s»",
		async (name) => {
			const w = await world();
			const { held } = await w.hold(w.ana, "list_projects", {});
			const reply = await w.run(held, { name });
			expect(reply.isError).toBe(true);
			expect(textOf(reply)).toContain("No encontrado");
		},
	);

	it.each([
		["a list of the name", ["delete_issue"]],
		["an object that reads as the name", { toString: () => "delete_issue" }],
		["a number", 7],
		["null", null],
		["nothing", undefined],
	])("a name that is no text (%s) is not found", async (_what, name) => {
		const w = await world();
		await w.task();
		await updateWorkspace(w.t.ctx, w.admin, w.ws.id, { mcpAllowDelete: true });
		const { held } = await w.hold(w.ana, "delete_issue", { issue: "OPN-1" });
		await updateWorkspace(w.t.ctx, w.admin, w.ws.id, { mcpAllowDelete: false });
		const before = await w.state();
		const reply = await w
			.host()
			.mcp.run(name as unknown as string, held.input, held.actor);
		expect(reply.isError).toBe(true);
		expect(textOf(reply)).toContain("No encontrado");
		expect(await w.state()).toEqual(before);
	});

	it("nothing runs from setup, nor once the extension was deactivated or replaced", async () => {
		const w = await world();
		await w.task();
		const { held } = await w.hold(w.ana, "add_comment", COMMENT);
		const early = sampleExtension({ id: "early" });
		const setup = early.setup.bind(early);
		let inSetup: ToolReply | null = null;
		early.setup = async (host) => {
			inSetup = await host.mcp.run(held.name, held.input, held.actor);
			return setup(host);
		};
		await w.t.extensions.activate(early);
		expect((inSetup as ToolReply | null)?.isError).toBe(true);
		expect((await w.run(held)).isError).toBe(true);
		await w.t.extensions.deactivate();
		expect((await w.run(held)).isError).toBe(true);
		expect((await w.state()).comments).toEqual([]);
	});

	it("is usable from start", async () => {
		const w = await world();
		await w.task();
		const { held } = await w.hold(w.ana, "add_comment", COMMENT);
		let host: HostApi | null = null;
		const next = sampleExtension({
			version: "2.0.0",
			parts: {
				start: async () => {
					await (host as HostApi).mcp.run(held.name, held.input, held.actor);
				},
			},
		});
		const setup = next.setup.bind(next);
		next.setup = async (h) => {
			host = h;
			return setup(h);
		};
		expect((await w.t.extensions.activate(next)).state).toBe("active");
		expect((await w.state()).comments).toHaveLength(1);
	});
});
