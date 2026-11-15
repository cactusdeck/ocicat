import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { createLabel, updateProfile } from "@cactusdeck/pulso-core";
import { MCP_TOOL_INPUTS } from "@cactusdeck/pulso-shared";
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
	portFromClient,
	RESPONSE_TOKEN_LIMIT,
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
const RUN_MJS = join(process.cwd(), "../../mcp-evals/run.mjs");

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
	const tok = await mintToken(r.ana, r.ws.id);
	const setup = portFromClient(await r.connect(tok.token, { name: "Setup" }));
	const agent = portFromClient(
		await r.connect(tok.token, { name: "Claude Desktop" }),
	);
	return { r, setup, agent };
}

describe("the scenario file", () => {
	it("has 20 scenarios with unique ids and well-formed steps", () => {
		expect(file.scenarios).toHaveLength(20);
		expect(new Set(file.scenarios.map((s) => s.id)).size).toBe(20);
		const tools = new Set<string>([...Object.keys(MCP_TOOL_INPUTS)]);
		for (const s of file.scenarios) {
			expect(s.prompt.length, s.id).toBeGreaterThan(20);
			expect(s.steps.length, s.id).toBeGreaterThan(0);
			for (const step of [...s.setup, ...s.steps])
				expect(tools.has(step.tool), `${s.id} ${step.tool}`).toBe(true);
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
		expect(file.requires.statuses).toContain("En revisión");
	});
});

describe("scripted scenarios (no model)", () => {
	for (const scenario of file.scenarios) {
		it(`${scenario.id}: ${scenario.title}`, async () => {
			const { setup, agent } = await boot();
			const vars = await seedScenario(setup, scenario);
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
			if (!step) return { content: [{ type: "text", text: "Hecho." }] };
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
				if (n > 8) return { content: [{ type: "text", text: "Listo." }] };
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
								input: { issue: "OPN-999", status: "Hecho" },
							},
						],
					};
				return { content: [{ type: "text", text: "No pude." }] };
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
			messages: [{ role: "user", content: "hola" }],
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
