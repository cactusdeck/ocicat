import type {
	ByeReason,
	ClientMessage,
	LiveEvent,
} from "@cactusdeck/pulso-shared";
import { ws } from "msw";

/**
 * One link for the whole run: each link listens on a shared BroadcastChannel and never lets go, so
 * a link per test would pile up listeners. Each fake adds its own handler to it.
 */
const link = ws.link("*/api/v1/realtime");

type Client = {
	send(data: string): void;
	close(code?: number, reason?: string): void;
};

/**
 * Stand-in for the live channel (the real one is `apps/server/src/realtime`): it answers every
 * connection with `hello` and every `watch` with `watching`, and keeps what the page sends. Tests
 * drive it with `event`, `bye`, `ping`, `drop`, `limit`; there is no ack for `here`, as in the server.
 */
export function createFakeRealtime() {
	const clients: Client[] = [];
	const received: ClientMessage[] = [];
	let connections = 0;
	let refusing = false;
	let limited = false;
	let muted = false;
	const out = (message: unknown) => {
		for (const c of clients) c.send(JSON.stringify(message));
	};
	const handler = link.addEventListener("connection", ({ client }) => {
		if (muted) return;
		connections++;
		if (refusing) {
			client.close(1006);
			return;
		}
		if (limited) {
			// The person has too many tabs: the newest is told and closed, without `hello`.
			client.send(JSON.stringify({ kind: "bye", reason: "limit" }));
			setTimeout(() => client.close(1000), 10);
			return;
		}
		clients.push(client);
		client.addEventListener("close", () => {
			const at = clients.indexOf(client);
			if (at >= 0) clients.splice(at, 1);
		});
		client.addEventListener("message", (e) => {
			try {
				const message = JSON.parse(String(e.data)) as ClientMessage;
				received.push(message);
				if (message.kind === "watch")
					client.send(
						JSON.stringify({
							kind: "watching",
							workspaceId: message.workspaceId,
						}),
					);
			} catch {
				// not ours
			}
		});
		client.send(
			JSON.stringify({
				kind: "hello",
				protocol: 1,
				connId: `c${connections}`,
				serverTime: Date.now(),
			}),
		);
	});
	return {
		handler,
		/** Messages the page sent, in order (`watch`, `here`, `pong`). */
		received,
		/** How many connections were attempted (refused ones included). */
		get connections() {
			return connections;
		},
		/** A channel the test installed takes over: this one stops answering (every handler hears every socket). */
		mute(on = true) {
			muted = on;
		},
		/** Sockets open now. */
		get open() {
			return clients.length;
		},
		/** Pushes a live event to every open socket. */
		event: (event: LiveEvent) => out({ kind: "event", event }),
		ping: () => out({ kind: "ping" }),
		/** `bye` and then the close, as the server does. */
		bye(reason: ByeReason) {
			out({ kind: "bye", reason });
			// The message has to reach the page before the close does.
			setTimeout(() => {
				for (const c of [...clients]) c.close(1000);
			}, 10);
		},
		/** The connection drops (server restart, network): the page sees a close without `bye`. */
		drop(code = 1006) {
			for (const c of [...clients]) c.close(code);
		},
		/** New connections are told `bye limit` and closed (the person has too many tabs open). */
		limit(on = true) {
			limited = on;
		},
		/** New connections are closed at once, as when the server is down. */
		refuse(on = true) {
			refusing = on;
		},
	};
}
export type FakeRealtime = ReturnType<typeof createFakeRealtime>;

/** Every test starts with a channel that only says `hello`; `installRealtime` swaps it for one the test drives. */
export const defaultRealtime = createFakeRealtime();
