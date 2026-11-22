import type { ExtensionCall } from "./host";

/** The host gave up on a call (5 s into a deactivation or a shutdown) before its module answered. */
export class Abandoned extends Error {}

/** Whether `thrown`, which may be the module's, is `Abandoned`. Never throws. */
export function wasAbandoned(thrown: unknown): boolean {
	try {
		return thrown instanceof Abandoned;
	} catch {
		// A proxy that cannot be asked is the module's, never this.
		return false;
	}
}

/**
 * What `work`, the module's, answers, or `Abandoned` as soon as the host gives
 * up on `call`: whoever waits is let go then, though the module's work may go
 * on by itself. An answer that still arrives is handed to `late` only.
 */
export function untilAbandoned<T>(
	call: Pick<ExtensionCall, "onAbandon">,
	work: () => T | Promise<T>,
	late?: (value: T) => unknown,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		let abandoned = false;
		call.onAbandon(() => {
			abandoned = true;
			reject(new Abandoned());
		});
		// Already given up on: the module is not even asked.
		if (abandoned) return;
		Promise.resolve()
			.then(work)
			.then((value) => (abandoned ? late?.(value) : resolve(value)), reject)
			.catch(() => {});
	});
}
