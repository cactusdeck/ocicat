// Types of run.mjs for the tests that import it (the file itself is plain JavaScript).
export interface ToolResult {
	isError: boolean;
	text: string;
	data: Record<string, unknown>;
}
export interface Port {
	tools(): Promise<
		{ name: string; description?: string; inputSchema: unknown }[]
	>;
	call(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
}
export interface Step {
	tool: string;
	args: Record<string, unknown>;
	expectText?: string[];
	expectError?: boolean;
	save?: Record<string, string>;
	as?: string[];
}
/** A setup step that sends a signed GitHub `pull_request` event naming the tasks in `refs`. */
export interface GithubPrStep {
	github_pr: {
		number: number;
		title: string;
		refs: string[];
		action?: string;
		repo?: string;
	};
}
export interface GithubHook {
	url: string;
	secret: string;
}
export interface Scenario {
	id: string;
	title: string;
	prompt: string;
	setup: (Step | GithubPrStep)[];
	steps: Step[];
	expect: {
		answer?: string[][];
		tasks?: Record<string, Record<string, unknown>>;
		created?: { count: number; each?: Record<string, unknown> };
		inbox?: { unread: number };
	};
}
export interface ScenarioFile {
	version: number;
	requires: {
		project: string;
		labels: string[];
		people: string[];
		statuses: string[];
		fields: { name: string; kind: "text" | "number" | "date" }[];
		templates: { name: string; type: "task" | "story" | "bug" | "epic" }[];
		/** Unread notices the token's person has when the run starts (s26 reads them). */
		unreadNotices: number;
	};
	scenarios: Scenario[];
}
export interface ScenarioResult {
	id: string;
	title: string;
	ok: boolean;
	toolsOk: boolean;
	missingTools: string[];
	extraTools: string[];
	stateOk: boolean;
	failures: string[];
	calls: number;
	scriptedCalls: number;
	callsOk: boolean;
	rejectedCalls: number;
	oversizeAnswers: number;
	usage: { input: number; output: number };
	stoppedBy: "calls" | "tokens" | null;
	error?: string;
}
export interface ModelReply {
	content: ({ type: string } & Record<string, unknown>)[];
	stop_reason?: string;
	usage?: { input_tokens?: number; output_tokens?: number };
}
export interface Model {
	step(req: {
		system: string;
		messages: { role: string; content: unknown }[];
		tools: Awaited<ReturnType<Port["tools"]>>;
	}): Promise<ModelReply>;
}
export const approxTokens: (text: string) => number;
export const RESPONSE_TOKEN_LIMIT: number;
export const SKIP_MESSAGE: string;
export function loadScenarios(path?: string): ScenarioFile;
export function fill<T>(value: T, vars: Record<string, unknown>): T;
export function applySave(
	vars: Record<string, unknown>,
	step: Step,
	data: unknown,
): void;
export function portFromClient(client: unknown): Port;
export function tagOf(scenario: Scenario, run?: string): string;
export function seedScenario(
	setupPort: Port,
	scenario: Scenario,
	opts?: { tag?: boolean; run?: string; githubHook?: GithubHook | null },
): Promise<Record<string, string>>;
export function needsGithub(scenario: Scenario): boolean;
export function sendGithubPr(
	hook: GithubHook,
	pr: GithubPrStep["github_pr"],
	delivery: string,
): Promise<void>;
export function listRefs(port: Port, project: string): Promise<Set<string>>;
export function runStep(
	port: Port,
	step: Step,
	vars: Record<string, unknown>,
): Promise<{ step: Step; res: ToolResult; problems: string[] }>;
export function runScript(
	port: Port,
	scenario: Scenario,
	vars: Record<string, unknown>,
): Promise<{ step: Step; res: ToolResult; problems: string[] }[]>;
export function checkFinalState(
	port: Port,
	scenario: Scenario,
	vars: Record<string, unknown>,
	before: Set<string>,
	project: string,
	answer?: string | null,
): Promise<string[]>;
export function toAnthropicTools(
	tools: Awaited<ReturnType<Port["tools"]>>,
): { name: string; description: string; input_schema: unknown }[];
export function anthropicModel(opts: {
	apiKey: string;
	model: string;
	baseUrl?: string;
	fetchFn?: typeof fetch;
}): Model;
export function runModelScenario(opts: {
	model: Model;
	port: Port;
	setupPort: Port;
	scenario: Scenario;
	project: string;
	onSeeded?: (vars: Record<string, string>) => void;
	run?: string;
	githubHook?: GithubHook | null;
	budget?: { used: number; max: number };
}): Promise<ScenarioResult>;
export interface Run {
	model: string;
	results: ScenarioResult[];
	stopped?: string;
}
export const DEFAULT_MAX_TOKENS: number;
export function runAll(opts: {
	models: { name: string; model: Model }[];
	scenarios: Scenario[];
	connect: (
		name: string,
	) => Promise<{ port: Port; close: () => Promise<unknown> }>;
	project: string;
	run?: string;
	githubHook?: GithubHook | null;
	maxTokens?: number;
	io?: { log(m: string): void };
	secrets?: (string | undefined)[];
}): Promise<Run[]>;
export function formatReport(runs: Run[]): string;
export function makeRedactor(
	secrets?: (string | undefined)[],
): (text: string) => string;
export function main(
	env?: Record<string, string | undefined>,
	argv?: string[],
	io?: { log(m: string): void; error(m: string): void },
	deps?: { fetchFn?: typeof fetch; reportDir?: string },
): Promise<number>;
