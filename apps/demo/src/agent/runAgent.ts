// Replays a script: its messages are shown as they are, its calls are made for
// real through `client`, and what they answer fills the placeholders of what
// follows. No language model is involved.
import type { Script } from "./script";

export type AgentClient = {
	call(
		tool: string,
		args: Record<string, unknown>,
	): Promise<{ ok: boolean; text: string }>;
};

export type AgentEvent =
	| { kind: "person" | "assistant"; text: string }
	| {
			kind: "call";
			tool: string;
			args: Record<string, unknown>;
			ok: boolean;
			result: string;
	  };

export type RunOptions = {
	/** Placeholders known before the first call (`started`: a status name). */
	vars?: Record<string, string>;
	onEvent?: (event: AgentEvent) => void;
	/** Time between steps, so a person can follow. */
	pause?: () => Promise<void>;
	signal?: AbortSignal;
};

function fill(value: unknown, vars: Record<string, string>): unknown {
	if (typeof value === "string")
		return value.replace(
			/\{(\w+)\}/g,
			(whole, name: string) => vars[name] ?? whole,
		);
	if (Array.isArray(value)) return value.map((v) => fill(v, vars));
	if (typeof value === "object" && value !== null)
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [k, fill(v, vars)]),
		);
	return value;
}

/** What a result teaches the rest of the script: a count, the new tasks' refs. */
function learn(text: string, vars: Record<string, string>): void {
	let result: { total?: unknown; created?: { ref?: unknown }[] };
	try {
		result = JSON.parse(text);
	} catch {
		return;
	}
	if (typeof result.total === "number") vars.total = String(result.total);
	if (Array.isArray(result.created))
		for (const [i, task] of result.created.entries())
			vars[`ref${i + 1}`] = String(task.ref);
}

/** Stops at the first refused call (and says so by throwing). */
export async function runAgent(
	script: Script,
	client: AgentClient,
	options: RunOptions = {},
): Promise<Record<string, string>> {
	const vars: Record<string, string> = { ...options.vars };
	for (const step of script) {
		await options.pause?.();
		if (options.signal?.aborted) break;
		if (step.kind !== "call") {
			options.onEvent?.({
				kind: step.kind,
				text: fill(step.text, vars) as string,
			});
			continue;
		}
		const args = fill(step.args, vars) as Record<string, unknown>;
		const { ok, text } = await client.call(step.tool, args);
		options.onEvent?.({
			kind: "call",
			tool: step.tool,
			args,
			ok,
			result: text,
		});
		if (!ok) throw new Error(`${step.tool}: ${text}`);
		learn(text, vars);
	}
	return vars;
}
