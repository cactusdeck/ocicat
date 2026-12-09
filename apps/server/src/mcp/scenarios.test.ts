import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	createCustomField,
	createGithubIntegration,
	createLabel,
	createTask,
	createTemplate,
	listStatuses,
	updateProfile,
	updateStatus,
} from "@cactusdeck/pulso-core";
import {
	formatToken,
	MCP_TOOL_INPUTS,
	TOKEN_KINDS,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	anthropicModel,
	applySave,
	checkFinalState,
	fill,
	formatReport,
	listRefs,
	loadScenarios,
	type Model,
	main,
	makeRedactor,
	portFromClient,
	RESPONSE_TOKEN_LIMIT,
	runAll,
	runModelScenario,
	runScript,
	type Scenario,
	SKIP_MESSAGE,
	seedScenario,
} from "../../../../mcp-evals/run.mjs";
import { mintToken } from "../testing/bearer";
import { bootMcp } from "../testing/mcp";
import { approxTokens } from "./format";

const file = loadScenarios();
const RUN_MJS = fileURLToPath(
	new URL("../../../../mcp-evals/run.mjs", import.meta.url),
);

/** A server with what `requires` in the scenario file promises, and two connections. */
async function boot() {
	const r = await bootMcp();
	for (const name of file.requires.labels)
		await createLabel(r.t.ctx, r.admin, r.ws.id, { name, color: "blue" });
	// The fixture names her "bea"; a real instance has a person called Bea.
	await updateProfile(
		r.t.ctx,
		{ kind: "user", userId: r.bea.user.id, via: "web" },
		{ name: "Bea" },
	);
	// The scenarios speak English: an English person and the English default statuses.
	await updateProfile(r.t.ctx, r.admin, { locale: "en" });
	const columns = await listStatuses(r.t.ctx, r.admin, r.open.id);
	for (const [i, status] of columns.entries())
		await updateStatus(r.t.ctx, r.admin, status.id, {
			name: file.requires.statuses[i] as string,
		});
	for (const f of file.requires.fields)
		await createCustomField(r.t.ctx, r.admin, r.open.id, f);
	for (const t of file.requires.templates)
		await createTemplate(r.t.ctx, r.admin, r.open.id, {
			name: t.name,
			body: {
				type: t.type,
				title: "",
				description: "",
				priority: "none",
				labelIds: [],
				assigneeIds: [],
				estimate: null,
				fields: {},
				subtasks: [],
			},
		});
	// Unread notices for the token's person: Bea assigns them tasks.
	for (let i = 0; i < file.requires.unreadNotices; i++)
		await createTask(
			r.t.ctx,
			{ kind: "user", userId: r.bea.user.id, via: "web" },
			{
				projectId: r.open.id,
				title: `Notice ${i}`,
				assigneeIds: [r.admin.userId],
			},
		);
	// A GitHub integration of this server: the setup of s35 posts a signed pull request to it.
	const github = await createGithubIntegration(r.t.ctx, r.admin, r.ws.id, {
		label: "acme/web",
	});
	const githubHook = {
		url: `${r.url}/api/v1/integrations/github/${github.integration.id}/events`,
		secret: github.secret,
	};
	const tok = await mintToken(r.ana, r.ws.id);
	const setup = portFromClient(await r.connect(tok.token, { name: "Setup" }));
	const agent = portFromClient(
		await r.connect(tok.token, { name: "Claude Desktop" }),
	);
	return { r, setup, agent, githubHook };
}

describe("the scenario file", () => {
	it("has 36 scenarios with unique ids and well-formed steps", () => {
		expect(file.scenarios).toHaveLength(36);
		expect(new Set(file.scenarios.map((s) => s.id)).size).toBe(36);
		const tools = new Set<string>([...Object.keys(MCP_TOOL_INPUTS)]);
		for (const s of file.scenarios) {
			expect(s.prompt.length, s.id).toBeGreaterThan(20);
			expect(s.steps.length, s.id).toBeGreaterThan(0);
			for (const step of [...s.setup, ...s.steps]) {
				if ("github_pr" in step) {
					expect(step.github_pr.refs.length, s.id).toBeGreaterThan(0);
					continue;
				}
				expect(tools.has(step.tool), `${s.id} ${step.tool}`).toBe(true);
			}
			expect(Object.keys(s.expect).length, s.id).toBeGreaterThan(0);
		}
	});

	it("uses every tool except the conditional delete_issue", () => {
		const used = new Set(
			file.scenarios.flatMap((s) => s.steps.map((x) => x.tool)),
		);
		const all = Object.keys(MCP_TOOL_INPUTS).filter(
			(n) => n !== "delete_issue",
		);
		expect([...used].sort()).toEqual(all.sort());
	});

	it("names the project, labels, person and statuses a real instance needs", () => {
		expect(file.requires.project).toBe("OPN");
		expect(file.requires.people).toEqual(["Bea"]);
		expect(file.requires.statuses).toContain("In review");
	});
});

describe("scripted scenarios (no model)", () => {
	for (const scenario of file.scenarios) {
		it(`${scenario.id}: ${scenario.title}`, async () => {
			const { setup, agent, githubHook } = await boot();
			const vars = await seedScenario(setup, scenario, { githubHook });
			const before = await listRefs(agent, file.requires.project);
			const outcomes = await runScript(agent, scenario, vars);
			expect(outcomes.flatMap((o) => o.problems)).toEqual([]);
			for (const o of outcomes)
				expect(approxTokens(o.res.text), o.step.tool).toBeLessThanOrEqual(
					RESPONSE_TOKEN_LIMIT,
				);
			const failures = await checkFinalState(
				agent,
				scenario,
				vars,
				before,
				file.requires.project,
			);
			expect(failures).toEqual([]);
		});
	}
});

/** A "model" that plays the scripted steps, to test the runner without a real one. */
function scriptedModel(
	scenario: Scenario,
	vars: Record<string, unknown>,
	finalText = "Done.",
): Model {
	let next = 0;
	return {
		async step({ messages }) {
			const last = messages[messages.length - 1];
			if (next > 0 && Array.isArray(last?.content)) {
				// The answer of the previous call: keep what the step asked to save.
				const prev = scenario.steps[next - 1];
				const text = (last.content as { content?: string }[])[0]?.content ?? "";
				if (prev?.save) applySave(vars, prev, JSON.parse(text));
			}
			const step = scenario.steps[next];
			if (!step) return { content: [{ type: "text", text: finalText }] };
			next++;
			return {
				content: [
					{
						type: "tool_use",
						id: `call_${next}`,
						name: step.tool,
						input: fill(step.args, vars),
					},
				],
				usage: { input_tokens: 100, output_tokens: 20 },
			};
		},
	};
}

describe("the real-model runner, with a simulated model", () => {
	it("scores a model that follows the script as fully correct", async () => {
		const results = [];
		for (const id of ["s02", "s03", "s11", "s14"]) {
			const scenario = file.scenarios.find((s) => s.id === id) as Scenario;
			const { setup, agent } = await boot();
			const vars: Record<string, unknown> = {};
			const model = scriptedModel(scenario, vars);
			results.push(
				await runModelScenario({
					model,
					port: agent,
					setupPort: setup,
					scenario,
					project: file.requires.project,
					onSeeded: (seeded) => Object.assign(vars, seeded),
				}),
			);
		}
		for (const r of results) {
			expect(r.failures, r.id).toEqual([]);
			expect(r.ok, r.id).toBe(true);
			expect(r.toolsOk, r.id).toBe(true);
			expect(r.calls, r.id).toBe(r.scriptedCalls);
			expect(r.rejectedCalls, r.id).toBe(r.id === "s14" ? 1 : 0);
		}
		expect(results[0]?.usage.input).toBeGreaterThan(0);
		const md = formatReport([{ model: "simulado", results }]);
		expect(md).toContain("## simulado");
		expect(md).toContain("Passed 4/4");
	});

	it("flags a model that picks the wrong tool, leaves the state unchanged and makes too many calls", async () => {
		const scenario = file.scenarios.find((s) => s.id === "s05") as Scenario;
		const { setup, agent } = await boot();
		let n = 0;
		const lazy: Model = {
			async step() {
				n++;
				if (n > 8) return { content: [{ type: "text", text: "Ready." }] };
				return {
					content: [
						{ type: "tool_use", id: `c${n}`, name: "get_context", input: {} },
					],
				};
			},
		};
		const r = await runModelScenario({
			model: lazy,
			port: agent,
			setupPort: setup,
			scenario,
			project: file.requires.project,
		});
		expect(r.ok).toBe(false);
		expect(r.toolsOk).toBe(false);
		expect(r.missingTools).toEqual(["search_issues", "update_issue"]);
		expect(r.extraTools).toEqual(["get_context"]);
		expect(r.stateOk).toBe(false);
		expect(r.failures.join("\n")).toContain("status");
		expect(r.callsOk).toBe(false);
		expect(formatReport([{ model: "perezoso", results: [r] }])).toContain(
			"FAIL",
		);
	});

	it("counts a call the server rejects as a rejected call", async () => {
		const scenario = file.scenarios.find((s) => s.id === "s05") as Scenario;
		const { setup, agent } = await boot();
		let n = 0;
		const clumsy: Model = {
			async step() {
				n++;
				if (n === 1)
					return {
						content: [
							{
								type: "tool_use",
								id: "c1",
								name: "update_issue",
								input: { issue: "OPN-999", status: "Done" },
							},
						],
					};
				return { content: [{ type: "text", text: "I could not." }] };
			},
		};
		const r = await runModelScenario({
			model: clumsy,
			port: agent,
			setupPort: setup,
			scenario,
			project: file.requires.project,
		});
		expect(r.rejectedCalls).toBe(1);
		expect(r.ok).toBe(false);
	});
});

describe("isolation, failures and limits of a real run (simulated models)", () => {
	async function bootRun() {
		const { r, setup, agent } = await boot();
		const tok = await mintToken(r.ana, r.ws.id);
		const open = async () => {
			const client = await r.connect(tok.token, { name: "eval" });
			return { port: portFromClient(client), close: async () => {} };
		};
		return { r, agent, setup, open };
	}

	/** Behaves as instructed: looks only at tasks whose title starts with the tag in the system prompt. */
	const tidyModel = (): Model => {
		let found: string | undefined;
		let stage = 0;
		return {
			async step({ system, messages }) {
				const tag = /"(\[[^"]+\])"/.exec(system)?.[1] ?? "";
				stage++;
				if (stage === 1)
					return {
						content: [
							{
								type: "tool_use",
								id: "a",
								name: "search_issues",
								input: { project: "OPN", query: "Publish" },
							},
						],
					};
				if (stage === 2) {
					const last = messages[messages.length - 1]?.content as {
						content: string;
					}[];
					const items = JSON.parse(last[0]?.content ?? "{}").items as {
						ref: string;
						title: string;
					}[];
					found = items.find((i) => i.title.startsWith(tag))?.ref;
					return {
						content: [
							{
								type: "tool_use",
								id: "b",
								name: "update_issue",
								input: { issue: found, status: "Done" },
							},
						],
					};
				}
				return { content: [{ type: "text", text: "Done." }] };
			},
		};
	};

	it("gives each model of a run its own tag, so the second never sees or touches the first one's tasks", async () => {
		const { agent, open } = await bootRun();
		const s05 = file.scenarios.filter((s) => s.id === "s05");
		const runs = await runAll({
			models: [
				{ name: "m0", model: tidyModel() },
				{ name: "m1", model: tidyModel() },
			],
			scenarios: s05,
			connect: open,
			project: file.requires.project,
			run: "r1",
		});
		expect(runs.map((x) => x.results[0]?.ok)).toEqual([true, true]);
		const all = await agent.call("search_issues", {
			project: "OPN",
			limit: 50,
		});
		// Without the tasks that only give the token's person an unread notice.
		const items = (
			all.data.items as { title: string; status: string }[]
		).filter((i) => !i.title.startsWith("Notice "));
		expect(items).toHaveLength(4);
		const byTag = (t: string) => items.filter((i) => i.title.startsWith(t));
		for (const tag of ["[s05-r1-0]", "[s05-r1-1]"]) {
			expect(
				byTag(tag)
					.map((i) => i.status)
					.sort(),
			).toEqual(["Done", "To do"]);
		}
	});

	it("catches an API error per scenario, records it and keeps the report", async () => {
		const { open } = await bootRun();
		const flaky: Model = {
			async step({ system }) {
				if (system.includes("[s05"))
					throw new Error("The model API answered 529: overloaded");
				return { content: [{ type: "text", text: "ok" }] };
			},
		};
		const runs = await runAll({
			models: [{ name: "flaky", model: flaky }],
			scenarios: file.scenarios.filter((s) => ["s05", "s03"].includes(s.id)),
			connect: open,
			project: file.requires.project,
			run: "r2",
		});
		const results = runs[0]?.results ?? [];
		expect(results.map((x) => x.id)).toEqual(["s03", "s05"]);
		const failed = results.find((x) => x.id === "s05");
		expect(failed).toMatchObject({ ok: false });
		expect(failed?.error).toContain("529");
		const md = formatReport(runs);
		expect(md).toContain("ERROR");
		expect(md).toContain("529");
	});

	it("stops a scenario at maxCalls, counting every parallel tool_use", async () => {
		const { setup, agent } = await boot();
		const scenario = file.scenarios.find((s) => s.id === "s05") as Scenario;
		const greedy: Model = {
			async step() {
				return {
					content: Array.from({ length: 5 }, (_, i) => ({
						type: "tool_use",
						id: `c${i}`,
						name: "get_context",
						input: {},
					})),
				};
			},
		};
		const r = await runModelScenario({
			model: greedy,
			port: agent,
			setupPort: setup,
			scenario,
			project: file.requires.project,
		});
		expect(r.calls).toBe(scenario.steps.length * 2 + 2);
		expect(r.stoppedBy).toBe("calls");
		expect(r.ok).toBe(false);
	});

	it("stops the whole run at the token ceiling and still reports", async () => {
		const { open } = await bootRun();
		const pricey: Model = {
			async step() {
				return {
					content: [{ type: "text", text: "ok" }],
					usage: { input_tokens: 100, output_tokens: 100 },
				};
			},
		};
		const runs = await runAll({
			models: [{ name: "pricey", model: pricey }],
			scenarios: file.scenarios.filter((s) =>
				["s05", "s03", "s02"].includes(s.id),
			),
			connect: open,
			project: file.requires.project,
			run: "r3",
			maxTokens: 150,
		});
		expect(runs[0]?.results).toHaveLength(1);
		expect(runs[0]?.stopped).toContain("token ceiling");
		expect(formatReport(runs)).toContain("token ceiling");
	});

	it("judges the final answer of the read-only scenarios (s18, s19)", async () => {
		const good: Record<string, string> = {
			s18: "There are 5 tasks in OPN.",
			s19: "You see the OPN project; labels: bug, ui, blocked; in your queue: Prepare the meeting.",
		};
		for (const id of ["s18", "s19"]) {
			const scenario = file.scenarios.find((s) => s.id === id) as Scenario;
			for (const [text, ok] of [
				[good[id] as string, true],
				["Ready.", false],
			] as const) {
				const { setup, agent } = await boot();
				const vars: Record<string, unknown> = {};
				const r = await runModelScenario({
					model: scriptedModel(scenario, vars, text),
					port: agent,
					setupPort: setup,
					scenario,
					project: file.requires.project,
					onSeeded: (seeded) => Object.assign(vars, seeded),
				});
				expect(r.stateOk, `${id} ${text}`).toBe(ok);
				if (!ok) expect(r.failures.join("\n")).toContain("answer");
			}
		}
	});
});

describe("secrets never reach the log or the reports", () => {
	it("redacts the keys and anything shaped like a token", () => {
		const redact = makeRedactor(["my-own-secret-value"]);
		const out = redact(
			"a sk-ant-api03-AbC_d-9 b ocicat_pat_abcd1234_xyz c ocicat_oat_q1 d ocicat_ort_w2 e my-own-secret-value f",
		);
		expect(out).not.toMatch(/sk-ant|ocicat_(pat|oat|ort)|my-own/);
		expect(out).toContain("[redacted]");
		expect(out).toContain(" f");
	});

	it("masks ocicat_pat_, ocicat_oat_, ocicat_ort_ tokens", () => {
		const redact = makeRedactor([]);
		for (const kind of TOKEN_KINDS) {
			const token = `ocicat_${kind}_AbCd1234_${"Zy9".repeat(10)}Q1`;
			const out = redact(`before ${token} after`);
			expect(out.includes(token)).toBe(false);
			expect(out.includes(`ocicat_${kind}_`)).toBe(false);
			expect(out === "before [redacted] after").toBe(true);
			// The shape the server hands out, so the mask fits real tokens.
			expect(formatToken(kind, "AbCd1234", `${"Zy9".repeat(10)}Q1`)).toBe(
				token,
			);
		}
	});

	it("an API error that echoes the key and the Pulso token is clean in the log, the .md and the .json", async () => {
		const { r } = await boot();
		const tok = await mintToken(r.ana, r.ws.id);
		const key = "sk-ant-fakekey-1234567890";
		const dir = mkdtempSync(join(tmpdir(), "pulso-evals-"));
		const lines: string[] = [];
		const io = {
			log: (m: string) => lines.push(m),
			error: (m: string) => lines.push(m),
		};
		const fetchFn = (async () =>
			new Response(
				`invalid x-api-key ${key}; Authorization: Bearer ${tok.token}`,
				{
					status: 401,
				},
			)) as unknown as typeof fetch;
		try {
			const code = await main(
				{
					ANTHROPIC_API_KEY: key,
					PULSO_EVAL_URL: r.url,
					PULSO_EVAL_TOKEN: tok.token,
					PULSO_EVAL_MODELS: "m",
				},
				["--only", "s05"],
				io,
				{ fetchFn, reportDir: dir },
			);
			expect(code).toBe(1);
			const files = readdirSync(dir);
			expect(files.some((f) => f.endsWith(".md"))).toBe(true);
			expect(files.some((f) => f.endsWith(".json"))).toBe(true);
			const everything = [
				...lines,
				...files.map((f) => readFileSync(join(dir, f), "utf8")),
			].join("\n");
			expect(everything).toContain("401");
			expect(everything).toContain("ERROR");
			expect(everything).not.toContain(key);
			expect(everything).not.toContain(tok.token);
			expect(everything).not.toMatch(/sk-ant-|ocicat_pat_/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the GitHub setup of s35", () => {
	const scenario = file.scenarios.find((s) => s.id === "s35") as Scenario;

	it("links the pull request to the task the agent then reads, with the title and state", async () => {
		const { setup, agent, githubHook } = await boot();
		const vars = await seedScenario(setup, scenario, { githubHook });
		const res = await agent.call("get_issue", { issue: vars.a as string });
		expect(res.data.links).toEqual([
			expect.objectContaining({
				kind: "pr",
				ref: "acme/web#87",
				state: "open",
				author: "octo",
			}),
		]);
	});

	it("refuses to seed without an integration, and the command skips the scenario and says why", async () => {
		const { setup } = await boot();
		await expect(seedScenario(setup, scenario)).rejects.toThrow(
			/needs a GitHub integration/,
		);
		const dir = mkdtempSync(join(tmpdir(), "pulso-evals-"));
		const lines: string[] = [];
		const io = {
			log: (m: string) => lines.push(m),
			error: (m: string) => lines.push(m),
		};
		const fetchFn = (async () => {
			throw new Error("no model call expected");
		}) as unknown as typeof fetch;
		try {
			const code = await main(
				{
					ANTHROPIC_API_KEY: "sk-ant-fakekey-1234567890",
					PULSO_EVAL_URL: "http://127.0.0.1:9",
					PULSO_EVAL_TOKEN: "ocicat_pat_fake1234_xyz",
					PULSO_EVAL_MODELS: "m",
				},
				["--only", "s35"],
				io,
				{ fetchFn, reportDir: dir },
			);
			expect(code).toBe(0);
			expect(lines.join("\n")).toContain("Skipped s35");
			expect(lines.join("\n")).toContain("PULSO_EVAL_GITHUB_URL");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the s18 answer", () => {
	it("accepts 5 as a number, not inside 15 or 2025", async () => {
		const scenario = file.scenarios.find((s) => s.id === "s18") as Scenario;
		for (const [text, ok] of [
			["There are 5 tasks.", true],
			["There are five.", true],
			["There are 15 tasks.", false],
			["In 2025 there were 50.", false],
		] as const) {
			const { setup, agent } = await boot();
			const vars: Record<string, unknown> = {};
			const r = await runModelScenario({
				model: scriptedModel(scenario, vars, text),
				port: agent,
				setupPort: setup,
				scenario,
				project: file.requires.project,
				onSeeded: (seeded) => Object.assign(vars, seeded),
			});
			expect(r.stateOk, text).toBe(ok);
		}
	});
});

describe("the Anthropic adapter", () => {
	it("sends the key as a header, the MCP tools as input_schema, and returns the reply", async () => {
		let seen: { url: string; init: RequestInit } | undefined;
		const fetchFn = (async (url: string, init: RequestInit) => {
			seen = { url, init };
			return new Response(
				JSON.stringify({
					content: [{ type: "text", text: "ok" }],
					stop_reason: "end_turn",
				}),
				{ status: 200 },
			);
		}) as unknown as typeof fetch;
		const model = anthropicModel({ apiKey: "fake-key", model: "m-1", fetchFn });
		const reply = await model.step({
			system: "sys",
			messages: [{ role: "user", content: "hello" }],
			tools: [
				{
					name: "get_context",
					description: "d",
					inputSchema: { type: "object" },
				},
			],
		});
		expect(reply.content[0]).toMatchObject({ text: "ok" });
		expect(seen?.url).toBe("https://api.anthropic.com/v1/messages");
		const headers = seen?.init.headers as Record<string, string>;
		expect(headers["x-api-key"]).toBe("fake-key");
		const body = JSON.parse(String(seen?.init.body));
		expect(body.model).toBe("m-1");
		expect(body.tools[0]).toEqual({
			name: "get_context",
			description: "d",
			input_schema: { type: "object" },
		});
	});

	it("turns an HTTP error into a thrown error without echoing the key", async () => {
		const fetchFn = (async () =>
			new Response("overloaded", { status: 529 })) as unknown as typeof fetch;
		const model = anthropicModel({ apiKey: "fake-key", model: "m", fetchFn });
		const err = await model
			.step({ system: "", messages: [], tools: [] })
			.catch((e: Error) => e);
		expect((err as Error).message).toContain("529");
		expect((err as Error).message).not.toContain("fake-key");
	});
});

describe("run.mjs as a command", () => {
	const clean = () => {
		const env = { ...process.env };
		delete env.ANTHROPIC_API_KEY;
		delete env.PULSO_EVAL_API_KEY;
		return env;
	};

	it("without a key it skips with a clear message and exits 0", () => {
		const res = spawnSync(process.execPath, [RUN_MJS], {
			env: clean(),
			encoding: "utf8",
		});
		expect(res.status).toBe(0);
		expect(res.stdout).toContain(SKIP_MESSAGE);
		expect(res.stdout).toContain("ANTHROPIC_API_KEY");
	});

	it("with a key but no instance it asks for PULSO_EVAL_URL and PULSO_EVAL_TOKEN and makes no request", () => {
		const res = spawnSync(process.execPath, [RUN_MJS], {
			env: { ...clean(), PULSO_EVAL_API_KEY: "fake-key" },
			encoding: "utf8",
		});
		expect(res.status).toBe(2);
		expect(res.stderr).toContain("PULSO_EVAL_URL");
		expect(res.stderr).not.toContain("fake-key");
	});
});
