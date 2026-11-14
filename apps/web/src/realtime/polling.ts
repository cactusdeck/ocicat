import type { QueryClient } from "@tanstack/react-query";
import { API_BASE } from "../api/client";
import { isPolling, subscribeConnection } from "./status";

/** How often queries on screen ask again while the live connection is down. */
export const POLL_MS = 30_000;

const serverAnswers = () =>
	fetch(`${API_BASE}/instance`, { cache: "no-store" }).then(
		(r) => r.ok,
		() => false,
	);

/**
 * With the live connection nothing is polled (events say what changed); without it every query on
 * screen asks again every 30 s, as well as when the focus returns. `me` and `instance` are left out:
 * the guards replace the whole app with an error when either fails, and a server that is down must
 * not blank a page that still shows its data. Returns the stop.
 */
export function pollWhileDown(
	qc: QueryClient,
	timers: {
		setInterval?: (fn: () => void, ms: number) => unknown;
		clearInterval?: (handle: unknown) => void;
	} = {},
): () => void {
	const set = timers.setInterval ?? ((fn, ms) => setInterval(fn, ms));
	const clear =
		timers.clearInterval ??
		((h) => clearInterval(h as ReturnType<typeof setInterval>));
	let handle: unknown = null;
	const sync = () => {
		if (isPolling() && handle === null) {
			handle = set(() => {
				// A server that does not answer would turn every screen on view into its error state:
				// ask something tiny first, and refetch only if it is there.
				void serverAnswers().then((up) => {
					if (!up) return;
					void qc.refetchQueries({
						type: "active",
						predicate: (q) =>
							q.queryKey[0] !== "me" && q.queryKey[0] !== "instance",
					});
				});
			}, POLL_MS);
		} else if (!isPolling() && handle !== null) {
			clear(handle);
			handle = null;
		}
	};
	sync();
	const off = subscribeConnection(sync);
	return () => {
		off();
		if (handle !== null) clear(handle);
		handle = null;
	};
}
