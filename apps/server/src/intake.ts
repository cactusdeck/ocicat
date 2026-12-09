/**
 * How long what is in flight is given once a deactivation or a shutdown
 * begins: a module's calls and maintenance steps are then abandoned. Shutdown
 * has 10 s in all.
 */
export const IN_FLIGHT_WAIT_MS = 5_000;

/**
 * Past the drain's bound, the margin for the answers decided at it (an
 * abandoned call's error, MCP's 503) to go out: then every connection that
 * remains is cut.
 */
export const ANSWERS_MARGIN_MS = 1_000;

/** The one switch of "Ocicat takes no new work", and the count of what it took. */
export interface Intake {
	/**
	 * From now on every new request (REST, the extension's, MCP, OAuth, files)
	 * is 503 and every WebSocket upgrade is refused. Synchronous: it is
	 * shutdown's first step.
	 */
	refuseNew(): void;
	refusing(): boolean;
	/** What is left of `IN_FLIGHT_WAIT_MS` since refusing began; all of it before. */
	drainLeft(): number;
	/**
	 * Counts `work` until it settles: a request's handler, its answer going
	 * out, or a tool's handler, which can outlive the answer (the client
	 * cancelled or went away).
	 */
	during<T>(work: () => Promise<T>): Promise<T>;
	/** Resolves when nothing counted is running. */
	idle(): Promise<void>;
}

export function createIntake(): Intake {
	let since: number | null = null;
	let running = 0;
	let waiting: Array<() => void> = [];
	return {
		refuseNew() {
			since ??= Date.now();
		},
		refusing: () => since !== null,
		drainLeft: () =>
			since === null
				? IN_FLIGHT_WAIT_MS
				: Math.max(0, since + IN_FLIGHT_WAIT_MS - Date.now()),
		async during(work) {
			running++;
			try {
				return await work();
			} finally {
				running--;
				if (running === 0) {
					for (const done of waiting) done();
					waiting = [];
				}
			}
		},
		idle: () =>
			running === 0
				? Promise.resolve()
				: new Promise((resolve) => {
						waiting.push(resolve);
					}),
	};
}
