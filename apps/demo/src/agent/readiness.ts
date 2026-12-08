// Whether the script can run on this copy of the demo. It speaks of the current
// cycle and makes three tasks: a copy kept for weeks has no current cycle left
// (a saved copy's dates are not moved), and a second run would repeat them.
import type { CycleDTO, TaskPageDTO } from "@cactusdeck/pulso-shared";
import type { Script } from "./script";

export type Blocker = "old" | "ran" | null;

type Get = <T>(path: string) => Promise<T>;

const titlesOf = (script: Script): string[] =>
	script.flatMap((step) =>
		step.kind === "call" && step.tool === "create_issue"
			? (step.args.issues as { title: string }[]).map((i) => i.title)
			: [],
	);

/** `scripts`: every language's, as the person may have switched since a run. */
export async function scriptBlocker(
	get: Get,
	projectId: string,
	scripts: readonly Script[],
): Promise<Blocker> {
	const made = new Set(scripts.flatMap(titlesOf));
	const tasks = await get<TaskPageDTO>(
		`/api/v1/projects/${projectId}/tasks?limit=200`,
	);
	if (tasks.items.some((task) => made.has(task.title))) return "ran";
	const cycles = await get<CycleDTO[]>(`/api/v1/projects/${projectId}/cycles`);
	return cycles.some((cycle) => cycle.state === "active") ? null : "old";
}
