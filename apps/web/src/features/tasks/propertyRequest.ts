export type TaskProperty =
	| "status"
	| "assign"
	| "priority"
	| "type"
	| "labels"
	| "due";

/** How long a request waits for the panel to load the task and draw its properties. */
const WAIT_MS = 5000;

let pending: { property: TaskProperty; at: number } | null = null;

/**
 * "Change the status of this row": the panel that opens for it is not drawn yet, so the wish waits
 * here and the properties pick it up when they appear.
 */
export function requestProperty(property: TaskProperty) {
	pending = { property, at: Date.now() };
}

export function takePropertyRequest(): TaskProperty | null {
	const request = pending;
	pending = null;
	return request && Date.now() - request.at < WAIT_MS ? request.property : null;
}
