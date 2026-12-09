// MCP evaluation harness. Two uses of the same scenario file (`scenarios.json`):
//  - the scripted run in `apps/server/src/mcp/scenarios.test.ts` (no model, part of `pnpm test`);
//  - this file as a command: it plays the scenarios against REAL models and writes a report.
//    It needs a key (ANTHROPIC_API_KEY or OCICAT_EVAL_API_KEY) and does nothing without one.
//    It never runs in CI. See mcp-evals/README.md.
import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

/**
 * A function that blanks every secret in a text: the given literals (keys, tokens) and anything
 * shaped like an Ocicat token (`ocicat_pat_`, `ocicat_oat_`, `ocicat_ort_`) or an Anthropic key.
 * Every message that is logged or stored goes through one.
 */
export function makeRedactor(secrets = []) {
	const literals = secrets.filter(
		(x) => typeof x === "string" && x.length >= 8,
	);
	return (text) => {
		let out = String(text);
		for (const secret of literals) out = out.split(secret).join("[redacted]");
		return out
			.replace(/ocicat_(?:pat|oat|ort)_[A-Za-z0-9_-]+/g, "[redacted]")
			.replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]");
	};
}

/** Documented approximation (no tokenizer dependency): four characters per token. */
export const approxTokens = (text) => Math.ceil(text.length / 4);
/** What one tool answer may weigh (spec 7.8). */
export const RESPONSE_TOKEN_LIMIT = 4000;

export function loadScenarios(path = join(here, "scenarios.json")) {
	return JSON.parse(readFileSync(path, "utf8"));
}

/** Replaces `{name}` with `vars.name` everywhere in a value; unknown names stay as they are. */
export function fill(value, vars) {
	if (typeof value === "string")
		return value.replace(/\{(\w+)\}/g, (m, k) =>
			Object.hasOwn(vars, k) ? String(vars[k]) : m,
		);
	if (Array.isArray(value)) return value.map((v) => fill(v, vars));
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [k, fill(v, vars)]),
		);
	return value;
}

const at = (data, path) =>
	path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), data);

/** Copies `step.save` ({ name: "dotted.path" }) from a tool answer into `vars`. */
export function applySave(vars, step, data) {
	for (const [name, path] of Object.entries(step.save ?? {})) {
		const v = at(data, path);
		if (v !== undefined) vars[name] = v;
	}
}

/** A port is the three things the harness needs from an MCP client. */
export function portFromClient(client) {
	return {
		async tools() {
			return (await client.listTools()).tools;
		},
		async call(name, args = {}) {
			let res;
			try {
				res = await client.callTool({ name, arguments: args });
			} catch (err) {
				return { isError: true, text: String(err?.message ?? err), data: {} };
			}
			const text = res.content?.[0]?.text ?? "";
			let data = {};
			if (!res.isError) {
				try {
					data = JSON.parse(text);
				} catch {
					data = {};
				}
			}
			return { isError: res.isError === true, text, data };
		},
	};
}

/**
 * The tag that keeps one scenario's tasks apart from the others in a shared project. `run` is
 * `<run id>-<model index>` in a real run, so two models or two runs never share tasks.
 */
export const tagOf = (scenario, run = "") =>
	`[${scenario.id}${run ? `-${run}` : ""}] `;

/**
 * What a `github_pr` setup step sends: a signed `pull_request` event, as GitHub would, to the
 * events address of a GitHub integration of the instance (`hook = { url, secret }`). The pull
 * request's title names the tasks (`refs`), so Ocicat links it to them.
 */
export async function sendGithubPr(hook, pr, delivery) {
	const repo = pr.repo ?? "acme/web";
	const refs = (pr.refs ?? []).join(" ");
	const body = JSON.stringify({
		action: pr.action ?? "opened",
		pull_request: {
			number: pr.number,
			title: `${refs} ${pr.title}`.trim(),
			body: null,
			html_url: `https://github.com/${repo}/pull/${pr.number}`,
			state: "open",
			draft: false,
			merged: false,
			user: { login: "octo" },
			head: { ref: "feature" },
		},
		repository: { full_name: repo, default_branch: "main" },
	});
	const signature = `sha256=${createHmac("sha256", hook.secret).update(body).digest("hex")}`;
	const res = await fetch(hook.url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-github-event": "pull_request",
			"x-github-delivery": delivery,
			"x-hub-signature-256": signature,
		},
		body,
	});
	if (res.status !== 200)
		throw new Error(`GitHub event answered ${res.status}`);
	const result = await res.json();
	if (!(result.linked > 0))
		throw new Error("the pull request did not link to any task");
}

/** Whether a scenario needs a GitHub integration (it has a `github_pr` setup step). */
export const needsGithub = (scenario) =>
	scenario.setup.some((step) => step.github_pr);

/**
 * Runs the scenario's `setup` steps: MCP calls (with a port that is NOT the agent's session, so
 * an undo of the agent's session never touches the setup) and `github_pr` steps (a signed pull
 * request event sent to `githubHook = { url, secret }`). Titles get the scenario tag. Returns the
 * `vars` that map aliases to references (and `tag` to the scenario tag).
 */
export async function seedScenario(
	setupPort,
	scenario,
	{ tag = true, run = "", githubHook = null } = {},
) {
	const vars = { tag: tagOf(scenario, run) };
	for (const step of scenario.setup) {
		if (step.github_pr) {
			if (!githubHook)
				throw new Error(
					`${scenario.id} setup needs a GitHub integration (githubHook)`,
				);
			const pr = fill(step.github_pr, vars);
			await sendGithubPr(
				githubHook,
				pr,
				`eval-${scenario.id}-${run || "run"}-${pr.number}`,
			);
			continue;
		}
		const args = structuredClone(step.args);
		if (tag && Array.isArray(args.issues))
			for (const issue of args.issues)
				if (typeof issue.title === "string")
					issue.title = vars.tag + issue.title;
		const res = await setupPort.call(step.tool, fill(args, vars));
		if (res.isError)
			throw new Error(`${scenario.id} setup ${step.tool}: ${res.text}`);
		(step.as ?? []).forEach((alias, i) => {
			const ref = res.data.created?.[i]?.ref;
			if (!ref)
				throw new Error(`${scenario.id}: setup gave no task for ${alias}`);
			vars[alias] = ref;
		});
	}
	return vars;
}

/** Every task reference of a project, newest first, paging with the cursor. */
export async function listRefs(port, project) {
	const refs = [];
	let cursor;
	for (let i = 0; i < 200; i++) {
		const res = await port.call("search_issues", {
			project,
			limit: 50,
			...(cursor ? { cursor } : {}),
		});
		if (res.isError) throw new Error(`listRefs: ${res.text}`);
		for (const t of res.data.items ?? []) refs.push(t.ref);
		cursor = res.data.nextCursor;
		if (!cursor) break;
	}
	return new Set(refs);
}

/** One scripted step against a port: the answer plus what is wrong with it, if anything. */
export async function runStep(port, step, vars) {
	const res = await port.call(step.tool, fill(step.args, vars));
	const problems = checkStep(step, res, vars);
	if (!res.isError) applySave(vars, step, res.data);
	return { step, res, problems };
}

function checkStep(step, res, vars) {
	const problems = [];
	if (res.isError !== (step.expectError === true))
		problems.push(
			step.expectError
				? `${step.tool}: expected an error and got a success`
				: `${step.tool}: ${res.text}`,
		);
	for (const needle of fill(step.expectText ?? [], vars))
		if (!res.text.includes(needle))
			problems.push(`${step.tool}: the answer lacks "${needle}"`);
	const tokens = approxTokens(res.text);
	if (tokens > RESPONSE_TOKEN_LIMIT)
		problems.push(
			`${step.tool}: answer of ~${tokens} tokens (limit ${RESPONSE_TOKEN_LIMIT})`,
		);
	return problems;
}

/** The fixed script: every step in order. Returns each step's outcome. */
export async function runScript(port, scenario, vars) {
	const out = [];
	for (const step of scenario.steps) out.push(await runStep(port, step, vars));
	return out;
}

const sameSet = (a, b) =>
	a.length === b.length &&
	[...a].sort().join("\u0000") === [...b].sort().join("\u0000");

/** Compares a `get_issue` (full) answer with an expectation; returns the differences. */
function diffTask(ref, data, want) {
	const bad = [];
	for (const [key, val] of Object.entries(want)) {
		if (key === "assigneeCount") {
			const n = (data.assignees ?? []).length;
			if (n !== val) bad.push(`${ref}: ${n} assignees, expected ${val}`);
		} else if (key === "comments") {
			const bodies = (data.comments ?? []).map((c) => c.body ?? "");
			if (val.length === 0 && bodies.length > 0)
				bad.push(`${ref}: expected no comments, found ${bodies.length}`);
			for (const needle of val)
				if (!bodies.some((b) => b.includes(needle)))
					bad.push(`${ref}: no comment contains "${needle}"`);
		} else if (key === "attachments") {
			const n = (data.attachments ?? []).length;
			if (n !== val) bad.push(`${ref}: ${n} attachments, expected ${val}`);
		} else if (key === "fields") {
			for (const [name, value] of Object.entries(val))
				if (data.fields?.[name] !== value)
					bad.push(
						`${ref}: field ${name} is ${JSON.stringify(data.fields?.[name])}, expected ${JSON.stringify(value)}`,
					);
		} else if (key === "relations") {
			const lines = data.relations ?? [];
			for (const needle of val)
				if (!lines.some((l) => l === needle))
					bad.push(
						`${ref}: no relation "${needle}" (has ${JSON.stringify(lines)})`,
					);
		} else if (key === "links") {
			const refs = (data.links ?? []).map((l) => l.ref);
			for (const needle of val)
				if (!refs.includes(needle))
					bad.push(`${ref}: no link "${needle}" (has ${JSON.stringify(refs)})`);
		} else if (val === null) {
			if (data[key] !== undefined)
				bad.push(
					`${ref}: ${key} is ${JSON.stringify(data[key])}, expected none`,
				);
		} else if (Array.isArray(val)) {
			if (!sameSet(data[key] ?? [], val))
				bad.push(
					`${ref}: ${key} is ${JSON.stringify(data[key] ?? [])}, expected ${JSON.stringify(val)}`,
				);
		} else if (data[key] !== val) {
			bad.push(
				`${ref}: ${key} is ${JSON.stringify(data[key])}, expected ${JSON.stringify(val)}`,
			);
		}
	}
	return bad;
}

/** Whether `text` contains `needle` as a whole word or number ("5" is not in "15" or "2025"). */
function mentions(text, needle) {
	const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(
		`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`,
		"iu",
	).test(text);
}

/**
 * Compares the final state with `scenario.expect`. `before` is the set of references that
 * existed before the agent started (for the tasks it created). Returns the list of failures.
 */
export async function checkFinalState(
	port,
	scenario,
	vars,
	before,
	project,
	answer = null,
) {
	const failures = [];
	const read = async (ref) => {
		const res = await port.call("get_issue", { issue: ref, detail: "full" });
		if (res.isError) failures.push(`${ref}: cannot be read (${res.text})`);
		return res;
	};
	for (const [alias, want] of Object.entries(scenario.expect.tasks ?? {})) {
		const ref = vars[alias];
		const res = await read(ref);
		if (!res.isError)
			failures.push(...diffTask(ref, res.data, fill(want, vars)));
	}
	const created = scenario.expect.created;
	if (created) {
		const after = await listRefs(port, project);
		const fresh = [...after].filter((r) => !before.has(r));
		if (fresh.length !== created.count)
			failures.push(`${fresh.length} new tasks, expected ${created.count}`);
		for (const ref of fresh) {
			const res = await read(ref);
			if (!res.isError)
				failures.push(
					...diffTask(ref, res.data, fill(created.each ?? {}, vars)),
				);
		}
	}
	// `expect.inbox.unread`: the unread notices the token's person has at the end.
	if (scenario.expect.inbox) {
		const res = await port.call("list_inbox", {});
		if (res.isError) failures.push(`inbox: cannot be read (${res.text})`);
		else if (res.data.unread !== scenario.expect.inbox.unread)
			failures.push(
				`inbox: ${res.data.unread} unread, expected ${scenario.expect.inbox.unread}`,
			);
	}
	// `expect.answer`: groups of alternatives; the model's final text must contain one of each.
	// Only judged when there is a final text (the scripted run has none).
	if (answer !== null)
		for (const group of fill(scenario.expect.answer ?? [], vars))
			if (!group.some((a) => mentions(answer, a)))
				failures.push(
					`the answer lacks any of ${JSON.stringify(group)} (answer: "${answer.slice(0, 120)}")`,
				);
	return failures;
}

// ---------------------------------------------------------------- real models

const SYSTEM = (scenario, run) =>
	[
		"You are an agent working on a project board (Ocicat) using only the MCP tools you are given.",
		"Do what the person asks without asking for confirmation; when you finish, answer with one short sentence.",
		`The tasks of this exercise start their title with "${tagOf(scenario, run).trim()}": ignore the ones that do not, and start the title of every new task with that mark.`,
		"Use references such as OPN-12 when the tools ask for them.",
	].join("\n");

/** MCP tools in the shape of the Anthropic Messages API. */
export const toAnthropicTools = (tools) =>
	tools.map((t) => ({
		name: t.name,
		description: t.description ?? "",
		input_schema: t.inputSchema,
	}));

/**
 * A model backed by the Anthropic Messages API (plain `fetch`, no SDK). `fetchFn` is
 * injectable so tests never touch the network.
 */
export function anthropicModel({ apiKey, model, baseUrl, fetchFn = fetch }) {
	async function step({ system, messages, tools }) {
		const res = await fetchFn(
			`${baseUrl ?? "https://api.anthropic.com"}/v1/messages`,
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-api-key": apiKey,
					"anthropic-version": "2023-06-01",
				},
				body: JSON.stringify({
					model,
					max_tokens: 2048,
					system,
					messages,
					tools: toAnthropicTools(tools),
				}),
			},
		);
		if (!res.ok)
			throw new Error(
				`The model API answered ${res.status}: ${(await res.text()).slice(0, 300)}`,
			);
		return res.json();
	}
	return { step };
}

/**
 * Lets `model` solve the scenario with the tools of `port`, then checks the outcome.
 * `model.step({ system, messages, tools })` answers like the Messages API
 * (`content` blocks, `stop_reason`, optional `usage`). `onSeeded(vars)` lets a test see the
 * aliases of the seeded tasks (a real model never needs them).
 */
export async function runModelScenario({
	model,
	port,
	setupPort,
	scenario,
	project,
	onSeeded,
	run = "",
	githubHook = null,
	budget = { used: 0, max: Number.POSITIVE_INFINITY },
}) {
	const vars = await seedScenario(setupPort, scenario, { run, githubHook });
	onSeeded?.(vars);
	const before = await listRefs(port, project);
	const tools = await port.tools();
	const wanted = [...new Set(scenario.steps.map((s) => s.tool))];
	const maxCalls = scenario.steps.length * 2 + 2;
	const messages = [{ role: "user", content: fill(scenario.prompt, vars) }];
	let stoppedBy = null;
	let answer = "";
	const used = [];
	let rejected = 0;
	let oversize = 0;
	const usage = { input: 0, output: 0 };
	for (let turn = 0; turn < scenario.steps.length * 3 + 4; turn++) {
		const reply = await model.step({
			system: SYSTEM(scenario, run),
			messages,
			tools,
		});
		usage.input += reply.usage?.input_tokens ?? 0;
		usage.output += reply.usage?.output_tokens ?? 0;
		budget.used +=
			(reply.usage?.input_tokens ?? 0) + (reply.usage?.output_tokens ?? 0);
		messages.push({ role: "assistant", content: reply.content });
		const calls = reply.content.filter((b) => b.type === "tool_use");
		if (calls.length === 0) {
			answer = reply.content
				.filter((b) => b.type === "text")
				.map((b) => b.text)
				.join("\n");
			break;
		}
		if (budget.used >= budget.max) {
			stoppedBy = "tokens";
			break;
		}
		const results = [];
		for (const c of calls) {
			if (used.length >= maxCalls) {
				stoppedBy = "calls";
				break;
			}
			const res = await port.call(c.name, c.input ?? {});
			used.push(c.name);
			if (res.isError) rejected++;
			if (approxTokens(res.text) > RESPONSE_TOKEN_LIMIT) oversize++;
			results.push({
				type: "tool_result",
				tool_use_id: c.id,
				content: res.text,
				...(res.isError ? { is_error: true } : {}),
			});
		}
		if (stoppedBy) break;
		messages.push({ role: "user", content: results });
	}
	const failures = await checkFinalState(
		port,
		scenario,
		vars,
		before,
		project,
		answer,
	);
	const missingTools = wanted.filter((t) => !used.includes(t));
	const toolsOk = missingTools.length === 0;
	const callsOk = used.length <= maxCalls && stoppedBy !== "calls";
	return {
		id: scenario.id,
		title: scenario.title,
		ok:
			failures.length === 0 &&
			toolsOk &&
			callsOk &&
			oversize === 0 &&
			stoppedBy === null,
		stoppedBy,
		toolsOk,
		missingTools,
		extraTools: [...new Set(used)].filter((t) => !wanted.includes(t)),
		stateOk: failures.length === 0,
		failures,
		calls: used.length,
		scriptedCalls: scenario.steps.length,
		callsOk,
		rejectedCalls: rejected,
		oversizeAnswers: oversize,
		usage,
	};
}

/** The report as Markdown: one table per model, and the totals. */
export function formatReport(runs) {
	const lines = ["# MCP evaluation report", ""];
	for (const run of runs) {
		const n = run.results.length;
		const pass = run.results.filter((r) => r.ok).length;
		const tools = run.results.filter((r) => r.toolsOk).length;
		const state = run.results.filter((r) => r.stateOk).length;
		const calls = run.results.reduce((a, r) => a + r.calls, 0);
		const scripted = run.results.reduce((a, r) => a + r.scriptedCalls, 0);
		const tokens = run.results.reduce(
			(a, r) => ({
				input: a.input + r.usage.input,
				output: a.output + r.usage.output,
			}),
			{ input: 0, output: 0 },
		);
		lines.push(
			`## ${run.model}`,
			"",
			`Passed ${pass}/${n}. Tool choice ${tools}/${n}. Final state (parameters) ${state}/${n}. Calls ${calls} against ${scripted} scripted. Tokens: ${tokens.input} in, ${tokens.output} out.`,
			"",
			"| Scenario | Result | Tools | State | Calls (script) | Rejected |",
			"| --- | --- | --- | --- | --- | --- |",
		);
		for (const r of run.results)
			lines.push(
				`| ${r.id} ${r.title} | ${r.error ? "ERROR" : r.ok ? "ok" : "FAIL"}${r.stoppedBy ? ` (stopped: ${r.stoppedBy})` : ""} | ${r.toolsOk ? "ok" : `missing ${r.missingTools.join(", ")}`} | ${r.stateOk ? "ok" : "wrong"} | ${r.calls} (${r.scriptedCalls}) | ${r.rejectedCalls} |`,
			);
		if (run.stopped) lines.push("", `**Run stopped:** ${run.stopped}`);
		const bad = run.results.filter((r) => r.failures.length > 0);
		if (bad.length > 0) {
			lines.push("", "### Differences", "");
			for (const r of bad)
				for (const f of r.failures) lines.push(`- ${r.id}: ${f}`);
		}
		lines.push("");
	}
	return lines.join("\n");
}

/** The result recorded for a scenario that could not be played (API or connection error). */
function errorResult(scenario, error) {
	return {
		id: scenario.id,
		title: scenario.title,
		ok: false,
		error,
		toolsOk: false,
		missingTools: [...new Set(scenario.steps.map((s) => s.tool))],
		extraTools: [],
		stateOk: false,
		failures: [error],
		calls: 0,
		scriptedCalls: scenario.steps.length,
		callsOk: true,
		rejectedCalls: 0,
		oversizeAnswers: 0,
		stoppedBy: null,
		usage: { input: 0, output: 0 },
	};
}

/** Total tokens (input + output, all models) a run may spend before it stops by itself. */
export const DEFAULT_MAX_TOKENS = 3_000_000;

/**
 * Plays `scenarios` for each of `models` ([{ name, model }]). `connect(name)` opens an MCP
 * session and answers `{ port, close }`. Every model gets its own tag (`<run>-<index>`), so
 * nothing of one model or run is visible to another. An error in one scenario is recorded and
 * the run goes on; when `maxTokens` is spent the run stops. Never throws: it returns the
 * runs so the caller can always write the report.
 */
export async function runAll({
	models,
	scenarios,
	connect,
	project,
	run = Date.now().toString(36).slice(-5),
	githubHook = null,
	maxTokens = DEFAULT_MAX_TOKENS,
	io = { log() {} },
	secrets = [],
}) {
	const redact = makeRedactor(secrets);
	const budget = { used: 0, max: maxTokens };
	const runs = [];
	for (const [index, { name, model }] of models.entries()) {
		const entry = { model: name, results: [] };
		runs.push(entry);
		for (const scenario of scenarios) {
			if (budget.used >= budget.max) {
				entry.stopped = `token ceiling reached (${budget.used} of ${budget.max}); the rest was not run`;
				break;
			}
			let setup;
			let agent;
			try {
				setup = await connect("eval-setup");
				agent = await connect(`eval-${name}`);
				const r = await runModelScenario({
					model,
					port: agent.port,
					setupPort: setup.port,
					scenario,
					project,
					run: `${run}-${index}`,
					githubHook,
					budget,
				});
				io.log(`${name} ${r.id} ${r.ok ? "ok" : "FAIL"} (${r.calls} calls)`);
				r.failures = r.failures.map(redact);
				entry.results.push(r);
			} catch (err) {
				const message = redact(
					err instanceof Error ? err.message : String(err),
				);
				io.log(`${name} ${scenario.id} ERROR ${message}`);
				entry.results.push(errorResult(scenario, message));
			} finally {
				await agent?.close().catch(() => {});
				await setup?.close().catch(() => {});
			}
		}
		if (!entry.stopped && budget.used >= budget.max)
			entry.stopped = `token ceiling reached (${budget.used} of ${budget.max}); the rest was not run`;
	}
	return runs;
}

export const SKIP_MESSAGE =
	"MCP evals skipped: no API key. Set ANTHROPIC_API_KEY (or OCICAT_EVAL_API_KEY) to run them against a real model. They cost money and never run in CI; see mcp-evals/README.md.";

/**
 * The command. Returns the exit code: 0 done or skipped (no key), 1 some scenario failed,
 * 2 missing configuration.
 */
export async function main(
	env = process.env,
	argv = process.argv.slice(2),
	rawIo = console,
	deps = {},
) {
	const apiKey = env.ANTHROPIC_API_KEY || env.OCICAT_EVAL_API_KEY;
	const redact = makeRedactor([apiKey, env.OCICAT_EVAL_TOKEN]);
	const io = {
		log: (m) => rawIo.log(redact(m)),
		error: (m) => rawIo.error(redact(m)),
	};
	if (!apiKey) {
		io.log(SKIP_MESSAGE);
		return 0;
	}
	const url = env.OCICAT_EVAL_URL;
	const token = env.OCICAT_EVAL_TOKEN;
	if (!url || !token) {
		io.error(
			"Set OCICAT_EVAL_URL (the origin of a THROWAWAY Ocicat, e.g. http://127.0.0.1:8790) and OCICAT_EVAL_TOKEN (a write token of that instance).",
		);
		return 2;
	}
	const only = argv.includes("--only")
		? argv[argv.indexOf("--only") + 1]?.split(",")
		: null;
	const models = (env.OCICAT_EVAL_MODELS || "claude-sonnet-5-5")
		.split(",")
		.map((m) => m.trim());
	const file = loadScenarios();
	const githubHook =
		env.OCICAT_EVAL_GITHUB_URL && env.OCICAT_EVAL_GITHUB_SECRET
			? {
					url: env.OCICAT_EVAL_GITHUB_URL,
					secret: env.OCICAT_EVAL_GITHUB_SECRET,
				}
			: null;
	const scenarios = file.scenarios.filter((s) => {
		if (only && !only.includes(s.id)) return false;
		if (needsGithub(s) && !githubHook) {
			io.log(
				`Skipped ${s.id}: it needs OCICAT_EVAL_GITHUB_URL and OCICAT_EVAL_GITHUB_SECRET (a GitHub integration of the throwaway Ocicat).`,
			);
			return false;
		}
		return true;
	});

	const sdk = createRequire(join(root, "apps/server/package.json"));
	const { Client } = sdk("@modelcontextprotocol/sdk/client/index.js");
	const { StreamableHTTPClientTransport } = sdk(
		"@modelcontextprotocol/sdk/client/streamableHttp.js",
	);
	const connect = async (name) => {
		const client = new Client({ name, version: "1.0" });
		await client.connect(
			new StreamableHTTPClientTransport(
				new URL(`${url.replace(/\/$/, "")}/mcp`),
				{
					requestInit: { headers: { authorization: `Bearer ${token}` } },
				},
			),
		);
		return { port: portFromClient(client), close: () => client.close() };
	};
	const maxTokens = Number(env.OCICAT_EVAL_MAX_TOKENS) || DEFAULT_MAX_TOKENS;
	const runs = await runAll({
		models: models.map((name) => ({
			name,
			model: anthropicModel({
				apiKey,
				model: name,
				...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}),
				...(env.OCICAT_EVAL_API_URL
					? { baseUrl: env.OCICAT_EVAL_API_URL }
					: {}),
			}),
		})),
		scenarios,
		connect,
		project: file.requires.project,
		githubHook,
		maxTokens,
		io,
		secrets: [apiKey, token, env.OCICAT_EVAL_GITHUB_SECRET],
	});

	const dir = deps.reportDir ?? join(here, "reports");
	mkdirSync(dir, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	writeFileSync(
		join(dir, `${stamp}.json`),
		redact(JSON.stringify(runs, null, 2)),
	);
	writeFileSync(join(dir, `${stamp}.md`), redact(formatReport(runs)));
	io.log(`Report: ${join(dir, `${stamp}.md`)}`);
	return runs.every((r) => !r.stopped && r.results.every((x) => x.ok)) ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().then(
		(code) => process.exit(code),
		(err) => {
			const redact = makeRedactor([
				process.env.ANTHROPIC_API_KEY,
				process.env.OCICAT_EVAL_API_KEY,
				process.env.OCICAT_EVAL_TOKEN,
			]);
			console.error(redact(err instanceof Error ? err.message : String(err)));
			process.exit(2);
		},
	);
}
