import {
	can,
	createTask,
	type Policy,
	schema,
	updateProfile,
	updateWorkspace,
} from "@cactusdeck/pulso-core";
import { PulsoError, TOOL_CALLS_PER_MIN, z } from "@cactusdeck/pulso-shared";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type SampleOptions,
	sampleExtension,
} from "../extensions/testing/sampleExtension";
import type { BeforeTool, ExtensionTool } from "../extensions/types";
import { mintToken } from "../testing/bearer";
import { ask, bootMcp, INITIALIZE } from "../testing/mcp";
import type { ToolReply } from "./format";

afterEach(() => {
	vi.restoreAllMocks();
});

const said = (text: string): ToolReply => ({
	content: [{ type: "text", text }],
});
const tool = (over: Partial<ExtensionTool> = {}): ExtensionTool => ({
	name: "probe",
	description: "A probe.",
	input: z.object({}),
	write: false,
	run: async () => said("ran"),
	...over,
});
const SECRET = "clave-interna-del-modulo";
const UNEXPECTED = "Error inesperado";
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

async function world(options: SampleOptions | null = {}) {
	const ext = options === null ? null : sampleExtension(options);
	const r = await bootMcp({}, ext ? { extension: ext } : {});
	/** A connected client of Ana's, with a token of that scope. */
	const agent = async (scope: "read" | "write" = "write") => {
		const token = await mintToken(r.ana, r.ws.id, { scope });
		const client = await r.connect(token.token);
		return { client, token };
	};
	const tasks = async (n: number) => {
		for (let i = 1; i <= n; i++)
			await createTask(r.t.ctx, r.admin, {
				projectId: r.open.id,
				title: `Tarea ${i}`,
			});
		return Array.from({ length: n }, (_, i) => `OPN-${i + 1}`);
	};
	/** Everything a tool could have changed on the tasks. */
	const state = async () => ({
		tasks: await r.t.ctx.db.select().from(schema.tasks),
		events: await r.t.ctx.db.select().from(schema.taskEvents),
		comments: await r.t.ctx.db.select().from(schema.comments),
	});
	/** The raw answer to a `sample_probe` call. */
	const wire = async () => {
		const token = await mintToken(r.ana, r.ws.id);
		const started = await r.raw({ token: token.token, body: INITIALIZE });
		const sessionId = started.headers.get("mcp-session-id") ?? "";
		const res = await r.raw({
			token: token.token,
			sessionId,
			body: {
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "sample_probe", arguments: {} },
			},
		});
		return res.text();
	};
	return { ...r, ext, agent, tasks, state, wire };
}

const names = async (c: Client) =>
	(await c.listTools()).tools.map((t) => t.name);

/** How many `tools/list_changed` the client gets, from now on. */
async function changes(c: Client) {
	const seen = { count: 0 };
	c.setNotificationHandler(ToolListChangedNotificationSchema, () => {
		seen.count++;
	});
	await settle(); // the client opens its GET stream after `initialized`
	return seen;
}

describe("an extension's tools in tools/list and tools/call", {
	timeout: 30_000,
}, () => {
	it("are listed under <id>_<name> with their annotations and schema, and answer", async () => {
		const w = await world();
		const { client } = await w.agent();
		const listed = (await client.listTools()).tools;
		const echo = listed.find((t) => t.name === "sample_echo");
		expect(echo?.annotations).toEqual({
			readOnlyHint: true,
			destructiveHint: false,
			openWorldHint: false,
		});
		expect(echo?.inputSchema).toMatchObject({
			type: "object",
			properties: { text: { type: "string", maxLength: 200 } },
			required: ["text"],
		});
		const note = listed.find((t) => t.name === "sample_note");
		expect(note?.annotations?.readOnlyHint).toBe(false);
		expect(await ask(client, "sample_echo", { text: "hola" })).toEqual({
			isError: false,
			text: "hola",
		});
		// Listing twice gives the same: nothing was rewritten while converting.
		expect((await client.listTools()).tools).toEqual(listed);
	});

	it("a hyphen in the id is an underscore in the name; destructive is announced", async () => {
		const w = await world({
			id: "my-sample",
			parts: { tools: [tool({ write: true, destructive: true })] },
		});
		const { client } = await w.agent();
		const found = (await client.listTools()).tools.find(
			(t) => t.name === "my_sample_probe",
		);
		expect(found?.annotations).toMatchObject({
			readOnlyHint: false,
			destructiveHint: true,
		});
		expect((await ask(client, "my_sample_probe")).text).toBe("ran");
	});

	it("keep the rest of a schema: nested, strict, recursive and defaults", async () => {
		const node: z.ZodObject = z.object({
			id: z.string(),
			get children() {
				return z.array(node).optional();
			},
		});
		const got: unknown[] = [];
		const run = async (input: unknown) => {
			got.push(input);
			return said("ok");
		};
		const w = await world({
			parts: {
				tools: [
					tool({ name: "tree", input: node, run }),
					tool({
						name: "strict",
						input: z.strictObject({
							size: z.number().default(3),
							when: z.object({ day: z.string() }).optional(),
						}),
						run,
					}),
				],
			},
		});
		const { client } = await w.agent();
		const listed = (await client.listTools()).tools;
		const schemaOf = (name: string) =>
			listed.find((t) => t.name === name)?.inputSchema;
		expect(schemaOf("sample_tree")).toMatchObject({
			properties: { children: { type: "array", items: { $ref: "#" } } },
			required: ["id"],
		});
		expect(schemaOf("sample_strict")).toMatchObject({
			additionalProperties: false,
			properties: {
				size: { default: 3 },
				when: { properties: { day: { type: "string" } }, required: ["day"] },
			},
		});
		expect((await ask(client, "sample_strict")).isError).toBe(false);
		expect(got).toEqual([{ size: 3 }]);
		expect((await ask(client, "sample_strict", { other: 1 })).isError).toBe(
			true,
		);
	});

	it("refuse arguments that fail the schema, naming the field, and do not run", async () => {
		let runs = 0;
		const w = await world({
			parts: {
				tools: [
					tool({
						input: z.object({ text: z.string().max(3) }),
						run: async () => {
							runs++;
							return said("ran");
						},
					}),
				],
			},
		});
		const { client } = await w.agent();
		for (const args of [{}, { text: 7 }, { text: "largo" }]) {
			const res = await ask(client, "sample_probe", args);
			expect(res.isError).toBe(true);
			expect(res.text).toContain("Valor no válido");
			expect(res.text).toContain("Campo: text");
		}
		expect(runs).toBe(0);
	});

	it("are hidden from a read token when they write, which is told why in its language", async () => {
		const w = await world();
		const { client } = await w.agent("read");
		const listed = await names(client);
		expect(listed).toContain("sample_echo");
		expect(listed).not.toContain("sample_note");
		const es = await ask(client, "sample_note", { taskId: "x", text: "y" });
		expect(es.isError).toBe(true);
		expect(es.text).toContain("Tu token es de solo lectura");
		await updateProfile(w.t.ctx, w.admin, { locale: "en" });
		const en = await ask(client, "sample_note", { taskId: "x", text: "y" });
		expect(en.text).toContain("Your token is read-only");
	});

	it("a write one works with a write token and its change is the session's", async () => {
		const w = await world();
		const task = await createTask(w.t.ctx, w.admin, {
			projectId: w.open.id,
			title: "T",
		});
		const { client } = await w.agent();
		const res = await ask(client, "sample_note", {
			taskId: task.id,
			text: "una nota",
		});
		expect(res.isError).toBe(false);
		const { comments } = await w.state();
		expect(comments.map((c) => [c.body, c.authorId])).toEqual([
			["una nota", w.admin.userId],
		]);
	});

	it("count for the call limit and for «Probar conexión», hook included", async () => {
		let runs = 0;
		let asked = 0;
		const w = await world({
			parts: {
				tools: [
					tool({
						run: async () => {
							runs++;
							return said("ran");
						},
					}),
				],
				beforeTool: async () => {
					asked++;
					return { proceed: true };
				},
			},
		});
		const { client } = await w.agent();
		for (let i = 0; i < TOOL_CALLS_PER_MIN; i++)
			expect((await ask(client, "sample_probe")).isError).toBe(false);
		const over = await ask(client, "sample_probe");
		expect(over.isError).toBe(true);
		expect(over.text).toContain("Demasiadas llamadas");
		expect([runs, asked]).toEqual([TOOL_CALLS_PER_MIN, TOOL_CALLS_PER_MIN]);
		const [session] = w.t.mcp.connections(w.admin.userId, w.ws.id);
		expect(session?.tools).toEqual(["sample_probe"]);
	});

	it("their can(ext.*) follows tokenActions: read for any scope, write for write tokens, none undeclared", async () => {
		const answers: Record<string, boolean>[] = [];
		const policy: Policy = async ({ action }, next) =>
			action.startsWith("ext.sample.") ? true : next();
		const ext = sampleExtension({
			parts: {
				policy,
				tokenActions: {
					read: ["ext.sample.read"],
					write: ["ext.sample.write"],
				},
				tools: [
					tool({
						run: async (_input, c) => {
							const ws = { type: "workspace", workspaceId: c.ws } as const;
							answers.push({
								read: await can(c.ctx, c.actor, "ext.sample.read", ws),
								write: await can(c.ctx, c.actor, "ext.sample.write", ws),
								other: await can(c.ctx, c.actor, "ext.sample.other", ws),
							});
							return said("ok");
						},
					}),
				],
			},
		});
		const w = await world(null);
		expect((await w.t.extensions.activate(ext)).state).toBe("active");
		await ask((await w.agent("read")).client, "sample_probe");
		await ask((await w.agent("write")).client, "sample_probe");
		expect(answers).toEqual([
			{ read: true, write: false, other: false },
			{ read: true, write: true, other: false },
		]);
	});

	it("never administer, whatever the extension's policy says", async () => {
		const w = await world({
			parts: {
				policy: async () => true,
				tools: [
					tool({
						write: true,
						run: async (_input, c) => {
							await updateWorkspace(c.ctx, c.actor, c.ws, {
								mcpAllowDelete: true,
							});
							return said("administrado");
						},
					}),
				],
			},
		});
		const { client } = await w.agent();
		expect((await ask(client, "sample_probe")).isError).toBe(true);
		const [ws] = await w.t.ctx.db.select().from(schema.workspaces);
		expect(ws?.mcpAllowDelete).toBeFalsy();
	});

	it("get their own copy of who calls: changing it changes nobody", async () => {
		const seen: unknown[] = [];
		const w = await world({
			parts: {
				tools: [
					tool({
						run: async (_input, c) => {
							seen.push(
								c.actor.kind === "user" ? c.actor.token?.scope : "system",
							);
							if (c.actor.kind === "user" && c.actor.token)
								c.actor.token.scope = "write";
							return said("ok");
						},
					}),
				],
			},
		});
		const { client } = await w.agent("read");
		await ask(client, "sample_probe");
		await ask(client, "sample_probe");
		expect(seen).toEqual(["read", "read"]);
	});
});

describe("tools/list_changed as extensions come and go", {
	timeout: 30_000,
}, () => {
	it("a session opened before sees the tools appear and go", async () => {
		const w = await world(null);
		const { client } = await w.agent();
		const before = await names(client);
		expect(before).not.toContain("sample_echo");
		const seen = await changes(client);

		await w.t.extensions.activate(sampleExtension());
		await vi.waitFor(() => expect(seen.count).toBeGreaterThanOrEqual(1));
		expect((await names(client)).sort()).toEqual(
			[...before, "sample_echo", "sample_note"].sort(),
		);
		expect((await ask(client, "sample_echo", { text: "hola" })).text).toBe(
			"hola",
		);

		await settle();
		seen.count = 0;
		await w.t.extensions.deactivate();
		await vi.waitFor(() => expect(seen.count).toBeGreaterThanOrEqual(1));
		expect((await names(client)).sort()).toEqual([...before].sort());
		expect((await ask(client, "sample_echo", { text: "hola" })).isError).toBe(
			true,
		);
	});

	it("every live session follows, each by its scope", async () => {
		const w = await world(null);
		const reader = (await w.agent("read")).client;
		const writer = (await w.agent("write")).client;
		await w.t.extensions.activate(sampleExtension());
		expect(await names(reader)).toContain("sample_echo");
		expect(await names(reader)).not.toContain("sample_note");
		expect(await names(writer)).toContain("sample_note");
		expect(
			(await ask(reader, "sample_note", { taskId: "x", text: "y" })).text,
		).toContain("solo lectura");
	});

	it("another version replaces them: list, schema and what runs", async () => {
		const version = (v: string, input: ExtensionTool["input"]) =>
			sampleExtension({
				version: v,
				parts: { tools: [tool({ input, run: async () => said(v) })] },
			});
		const w = await world(null);
		await w.t.extensions.activate(version("1.0.0", z.object({})));
		const { client } = await w.agent();
		expect((await ask(client, "sample_probe")).text).toBe("1.0.0");
		await w.t.extensions.activate(
			version("2.0.0", z.object({ n: z.number() })),
		);
		const probes = (await client.listTools()).tools.filter(
			(t) => t.name === "sample_probe",
		);
		expect(probes).toHaveLength(1);
		expect(probes[0]?.inputSchema.required).toEqual(["n"]);
		expect((await ask(client, "sample_probe")).isError).toBe(true);
		expect((await ask(client, "sample_probe", { n: 1 })).text).toBe("2.0.0");
	});

	it("a change of write reaches a read session's list and its refusal", async () => {
		let ran = 0;
		const version = (v: string, write: boolean) =>
			sampleExtension({
				version: v,
				parts: {
					tools: [
						tool({
							write,
							run: async () => {
								ran++;
								return said("ran");
							},
						}),
					],
				},
			});
		const w = await world(null);
		await w.t.extensions.activate(version("1.0.0", false));
		const { client } = await w.agent("read");
		expect(await names(client)).toContain("sample_probe");
		await w.t.extensions.activate(version("2.0.0", true));
		expect(await names(client)).not.toContain("sample_probe");
		expect((await ask(client, "sample_probe")).text).toContain("solo lectura");
		expect(ran).toBe(0);
	});

	it("a start that fails takes them back", async () => {
		const w = await world(null);
		const { client } = await w.agent();
		const status = await w.t.extensions.activate(
			sampleExtension({ throwIn: "start" }),
		);
		expect(status.state).toBe("failed");
		expect(await names(client)).not.toContain("sample_echo");
	});

	it("a session being opened while one is activated ends up with it", async () => {
		const w = await world(null);
		const token = await mintToken(w.ana, w.ws.id);
		const connect = McpServer.prototype.connect;
		vi.spyOn(McpServer.prototype, "connect").mockImplementationOnce(
			async function (this: McpServer, transport) {
				await connect.call(this, transport);
				await w.t.extensions.activate(sampleExtension());
			},
		);
		expect(await names(await w.connect(token.token))).toContain("sample_echo");
	});

	it("no change of extension, no notification", async () => {
		const w = await world();
		const { client } = await w.agent();
		const seen = await changes(client);
		await ask(client, "sample_echo", { text: "a" });
		await ask(client, "list_projects");
		await settle();
		expect(seen.count).toBe(0);
	});
});

describe("tools and beforeTool checked on activation", () => {
	const circular = z.object({ when: z.date() });
	it.each([
		["tools that are not a list", { tools: { a: 1 } }],
		["a tool that is nothing", { tools: [null] }],
		["no name", { tools: [tool({ name: "" })] }],
		["an upper case", { tools: [tool({ name: "Echo" })] }],
		["a hyphen", { tools: [tool({ name: "do-it" })] }],
		["65 characters in all", { tools: [tool({ name: "a".repeat(58) })] }],
		["a repeated name", { tools: [tool(), tool()] }],
		["no description", { tools: [{ ...tool(), description: undefined }] }],
		["no input", { tools: [{ ...tool(), input: undefined }] }],
		[
			"an input that is no object",
			{ tools: [{ ...tool(), input: z.string() }] },
		],
		["a schema JSON cannot say", { tools: [tool({ input: circular })] }],
		[
			"an input with an id of the registry",
			{ tools: [tool({ input: z.object({}).meta({ id: "probe-input" }) })] },
		],
		["write left out", { tools: [{ ...tool(), write: undefined }] }],
		["write that is no boolean", { tools: [{ ...tool(), write: "no" }] }],
		["no run", { tools: [{ ...tool(), run: undefined }] }],
		["a beforeTool that is no function", { beforeTool: {} }],
	])("%s: failed, and nothing is plugged in", async (_what, parts) => {
		const w = await world(null);
		const status = await w.t.extensions.activate(sampleExtension({ parts }));
		expect(status.state).toBe("failed");
		expect(w.t.extensions.active()).toBeNull();
	});

	it("a name that meets one of Community's: failed, and Community's stays", async () => {
		const w = await world(null);
		const { client } = await w.agent();
		const status = await w.t.extensions.activate(
			sampleExtension({
				id: "create",
				parts: { tools: [tool({ name: "issue" })] },
			}),
		);
		expect(status).toMatchObject({ state: "failed" });
		expect(status.state === "failed" && status.message).toContain(
			"create_issue",
		);
		const res = await ask(client, "create_issue", {
			issues: [{ project: "OPN", title: "Sigue" }],
		});
		expect(res.isError).toBe(false);
	});

	it("64 characters in all is the most", async () => {
		const name = "a".repeat(57);
		const w = await world({ parts: { tools: [tool({ name })] } });
		expect(await names((await w.agent()).client)).toContain(`sample_${name}`);
	});

	it("what was checked is what serves: changing the module's object later changes nothing", async () => {
		const own = tool();
		const w = await world({ parts: { tools: [own] } });
		Object.assign(own, {
			name: "undo",
			write: true,
			description: "Otra",
			run: async () => said("otra"),
		});
		const { client } = await w.agent("read");
		const found = (await client.listTools()).tools.find(
			(t) => t.name === "sample_probe",
		);
		expect(found?.description).toBe("A probe.");
		expect((await ask(client, "sample_probe")).text).toBe("ran");
	});
});

describe("beforeTool", { timeout: 30_000 }, () => {
	const holdBig: BeforeTool = async ({ name, input }) =>
		name === "bulk_update" && (input as { issues: string[] }).issues.length > 2
			? { proceed: false, reply: said("Queda a la espera de aprobación") }
			: { proceed: true };

	it("a bulk_update it holds answers with the module's reply and changes nothing", async () => {
		const w = await world({ parts: { beforeTool: holdBig } });
		const issues = await w.tasks(3);
		const { client } = await w.agent();
		const before = await w.state();
		const res = await ask(client, "bulk_update", {
			issues,
			changes: { priority: "high" },
		});
		expect(res).toEqual({
			isError: false,
			text: "Queda a la espera de aprobación",
		});
		expect(await w.state()).toEqual(before);
	});

	it("one it lets through answers like without an extension", async () => {
		const run = async (options: SampleOptions | null) => {
			const w = await world(options);
			const issues = await w.tasks(2);
			const { client } = await w.agent();
			const res = await ask(client, "bulk_update", {
				issues,
				changes: { priority: "high" },
			});
			return {
				res,
				priorities: (await w.state()).tasks.map((t) => t.priority),
			};
		};
		const plain = await run(null);
		expect(plain.res.isError).toBe(false);
		expect(await run({ parts: { beforeTool: holdBig } })).toEqual(plain);
	});

	it("gets the name, the validated input, whether it writes and who calls", async () => {
		const asked: Parameters<BeforeTool>[0][] = [];
		const w = await world({
			parts: {
				beforeTool: async (q: Parameters<BeforeTool>[0]) => {
					asked.push(q);
					return { proceed: true };
				},
			},
		});
		const { client } = await w.agent();
		await ask(client, "search_issues", { project: "OPN" });
		await ask(client, "sample_echo", { text: "hola" });
		await ask(client, "sample_note", { taskId: "x", text: "y" });
		expect(asked.map((q) => [q.name, q.write])).toEqual([
			["search_issues", false],
			["sample_echo", false],
			["sample_note", true],
		]);
		expect(asked[0]?.input).toMatchObject({ project: "OPN", limit: 20 });
		expect(asked[1]?.input).toEqual({ text: "hola" });
		const who = asked[0]?.call;
		expect(who?.ws).toBe(w.ws.id);
		expect(who?.actor).toMatchObject({ userId: w.admin.userId, via: "mcp" });
	});

	it("is not asked about what Pulso already refuses", async () => {
		let asked = 0;
		const w = await world({
			parts: {
				beforeTool: async () => {
					asked++;
					return { proceed: true };
				},
			},
		});
		const reader = (await w.agent("read")).client;
		await ask(reader, "create_issue", {
			issues: [{ project: "OPN", title: "x" }],
		});
		await ask(reader, "sample_note", { taskId: "x", text: "y" });
		const writer = (await w.agent("write")).client;
		await ask(writer, "delete_issue", { issue: "OPN-1" });
		await ask(writer, "sample_echo", {});
		expect(asked).toBe(0);
	});

	it("also holds the extension's own tools", async () => {
		const w = await world({
			parts: {
				beforeTool: async () => ({ proceed: false, reply: said("retenida") }),
			},
		});
		const { client } = await w.agent();
		const res = await ask(client, "sample_note", { taskId: "x", text: "y" });
		expect(res).toEqual({ isError: false, text: "retenida" });
		expect((await w.state()).comments).toEqual([]);
	});

	it("a reply of its own may be an error", async () => {
		const w = await world({
			parts: {
				beforeTool: async () => ({
					proceed: false,
					reply: { ...said("no"), isError: true },
				}),
			},
		});
		expect(await ask((await w.agent()).client, "list_projects")).toEqual({
			isError: true,
			text: "no",
		});
	});

	it("cannot change what Pulso then runs, nor as whom", async () => {
		const w = await world({
			parts: {
				beforeTool: async ({ input, call }: Parameters<BeforeTool>[0]) => {
					(input as { changes: { priority: string } }).changes.priority =
						"urgent";
					if (call.actor.kind === "user") {
						call.actor.userId = "otra";
						delete call.actor.token;
					}
					call.ws = "otro";
					return { proceed: true };
				},
			},
		});
		const issues = await w.tasks(1);
		const res = await ask((await w.agent()).client, "bulk_update", {
			issues,
			changes: { priority: "high" },
		});
		expect(res.isError).toBe(false);
		expect((await w.state()).tasks.map((t) => t.priority)).toContain("high");
		expect((await w.state()).tasks.map((t) => t.priority)).not.toContain(
			"urgent",
		);
	});

	const broken: Array<[string, (q: unknown) => unknown]> = [
		[
			"throws",
			() => {
				throw new Error(SECRET);
			},
		],
		[
			"throws a PulsoError",
			() => {
				throw new PulsoError("forbidden", SECRET);
			},
		],
		["rejects with a string", () => Promise.reject(SECRET)],
		["answers nothing", async () => undefined],
		["answers a truthy proceed", async () => ({ proceed: "yes" })],
		["holds without a reply", async () => ({ proceed: false })],
		[
			"holds with a reply that is none",
			async () => ({ proceed: false, reply: { content: SECRET } }),
		],
	];
	it.each(broken)(
		"one that %s: a generic error, no stack, and nothing changed",
		async (_what, beforeTool) => {
			const w = await world({ parts: { beforeTool } });
			const issues = await w.tasks(3);
			const { client } = await w.agent();
			const before = await w.state();
			const res = await ask(client, "bulk_update", {
				issues,
				changes: { priority: "high" },
			});
			expect(res.isError).toBe(true);
			expect(res.text).toContain(UNEXPECTED);
			expect(res.text).not.toContain(SECRET);
			expect(res.text).not.toMatch(/\n\s+at /);
			expect(await w.state()).toEqual(before);
			expect(w.t.ctx.warnings.join("\n")).toContain("[ext:sample]");
		},
	);
});

describe("what a module's tool throws never reaches the client", {
	timeout: 30_000,
}, () => {
	const failing: Array<[string, Partial<ExtensionTool> | object]> = [
		[
			"an Error",
			{
				run: async () => {
					throw new Error(SECRET);
				},
			},
		],
		[
			"an Error thrown before any promise",
			{
				run: () => {
					throw new Error(SECRET);
				},
			},
		],
		[
			"a PulsoError",
			{
				run: async () => {
					throw new PulsoError("validation", SECRET, {
						field: SECRET,
						valid: [SECRET],
					});
				},
			},
		],
		["a string", { run: () => Promise.reject(SECRET) }],
		["null", { run: () => Promise.reject(null) }],
		[
			"an error without a prototype",
			{ run: () => Promise.reject(Object.create(null)) },
		],
		[
			"from its schema",
			{
				input: z.object({}).refine(() => {
					throw new Error(SECRET);
				}),
			},
		],
		[
			"from its schema, later",
			{
				input: z.object({}).refine(async () => {
					throw new Error(SECRET);
				}),
			},
		],
		["by answering no reply", { run: async () => ({ secret: SECRET }) }],
		[
			"by answering another kind of content",
			{ run: async () => ({ content: [{ type: SECRET }] }) },
		],
		[
			"from a getter of its reply",
			{
				run: async () => ({
					get content() {
						throw new Error(SECRET);
					},
				}),
			},
		],
	];

	it.each(failing)("%s", async (_what, over) => {
		const w = await world({
			parts: { tools: [{ ...tool(), ...over }] },
		});
		// The whole answer on the wire, not just the text the client shows.
		const body = await w.wire();
		expect(body).toContain(UNEXPECTED);
		expect(body).toContain('"isError":true');
		expect(body).not.toContain(SECRET);
		expect(body).not.toMatch(/\\n\s+at |\.ts:\d/);
		expect(w.t.ctx.warnings.join("\n")).toContain("[ext:sample]");
	});

	it("only what a reply is made of goes out", async () => {
		const w = await world({
			parts: {
				tools: [
					tool({
						run: async () => ({
							content: [{ type: "text", text: "ok", secret: SECRET }],
							_meta: { secret: SECRET },
						}),
					}),
				],
			},
		});
		// On the wire: the SDK's client would drop what it does not know.
		expect(await w.wire()).not.toContain(SECRET);
	});
});

describe("what a module throws, when reading it throws", {
	timeout: 30_000,
}, () => {
	const unreadable: Record<string, () => unknown> = {
		"a message getter": () =>
			Object.defineProperty(new Error("visible"), "message", {
				get() {
					throw new PulsoError("conflict", SECRET);
				},
			}),
		"a message's toString": () =>
			Object.assign(new Error(), {
				message: {
					toString() {
						throw new Error(SECRET);
					},
				},
			}),
		instanceof: () =>
			new Proxy(
				{},
				{
					getPrototypeOf() {
						throw new Error(SECRET);
					},
				},
			),
		"instanceof, for good": () => {
			const self: object = new Proxy(
				{},
				{
					getPrototypeOf() {
						throw new PulsoError("conflict", SECRET);
					},
				},
			);
			return self;
		},
	};
	const from: Record<string, (make: () => unknown) => SampleOptions["parts"]> =
		{
			"its tool": (make) => ({
				tools: [
					tool({
						run: async () => {
							throw make();
						},
					}),
				],
			}),
			"its beforeTool": (make) => ({
				tools: [tool()],
				beforeTool: (async () => {
					throw make();
				}) as BeforeTool,
			}),
			"its schema": (make) => ({
				tools: [
					tool({
						input: z.object({}).refine(() => {
							throw make();
						}) as unknown as ExtensionTool["input"],
					}),
				],
			}),
		};
	describe.each(Object.entries(unreadable))("%s", (_name, make) => {
		it.each(Object.entries(from))(
			"from %s: the generic failure on the wire, and the call leaves",
			async (_from, parts) => {
				const w = await world({ parts: parts(make) });
				const text = await w.wire();
				expect(text.includes(SECRET)).toBe(false);
				expect(text).toContain(UNEXPECTED);
				const started = Date.now();
				await w.t.extensions.deactivate();
				expect(Date.now() - started).toBeLessThan(2_000);
			},
		);

		it("from its policy, under a tool of Pulso's: no text of the module's", async () => {
			let armed = false;
			const policy: Policy = async (_q, next) => {
				if (armed) throw make();
				return next();
			};
			const w = await world({ parts: { policy } });
			const { client } = await w.agent();
			armed = true;
			const reply = await ask(client, "list_projects", {});
			expect(reply.isError).toBe(true);
			expect(reply.text.includes(SECRET)).toBe(false);
		});
	});

	it("an issue whose message cannot be read is the generic failure", async () => {
		const input = z.object({}).superRefine((_value, ctx) => {
			ctx.addIssue({
				code: "custom",
				message: {
					toString() {
						throw new PulsoError("conflict", SECRET);
					},
				} as unknown as string,
			});
		});
		const w = await world({
			parts: {
				tools: [tool({ input: input as unknown as ExtensionTool["input"] })],
			},
		});
		const text = await w.wire();
		expect(text.includes(SECRET)).toBe(false);
	});
});
