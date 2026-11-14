import type { LiveEvent } from "@cactusdeck/pulso-shared";

/** What was last said about a task by a live event: enough to tell the person who did what. */
export interface TaskChange {
	op: Extract<LiveEvent, { type: "task" }>["op"];
	actorId: string | null;
	ref: string;
}

const MAX = 200;
const changes = new Map<string, TaskChange>();

/** Remembers the latest event of each task (the most recent 200); called for every event as it arrives. */
export function noteTaskChange(event: LiveEvent): void {
	if (event.type !== "task") return;
	changes.delete(event.taskId);
	changes.set(event.taskId, {
		op: event.op,
		actorId: event.actorId,
		ref: event.ref,
	});
	if (changes.size > MAX) {
		const oldest = changes.keys().next().value;
		if (oldest !== undefined) changes.delete(oldest);
	}
}

export const lastTaskChange = (taskId: string): TaskChange | undefined =>
	changes.get(taskId);
