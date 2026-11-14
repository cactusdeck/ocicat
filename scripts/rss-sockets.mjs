// Opens many authenticated realtime sockets for `check:rss`, as the web app would:
// session cookie and Origin on the upgrade, `watch` after `hello`, `pong` for every `ping`.
// A socket counts as ready once the server answered `watching` (it applied the watch).
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// `ws` is a dependency of the server, not of the repository root.
const WebSocket = createRequire(join(root, "apps/server/package.json"))("ws");

/**
 * Opens `perPerson` sockets for each cookie and waits until all of them said `hello` and the
 * server acknowledged their `watch` with `watching`. Returns the sockets; the caller closes them.
 * Use an IP address in `url`: 200 simultaneous connects to "localhost" overrun the
 * IPv4/IPv6 fallback timer and some fail.
 * Throws if any socket fails to open within `timeoutMs`.
 */
export async function openWatchers({
	url,
	origin,
	workspaceId,
	cookies,
	perPerson,
	timeoutMs = 20_000,
}) {
	const sockets = [];
	let ready = 0;
	for (const cookie of cookies) {
		for (let i = 0; i < perPerson; i++) {
			const socket = new WebSocket(url, { headers: { cookie, origin } });
			socket.on("message", (data) => {
				let message;
				try {
					message = JSON.parse(String(data));
				} catch {
					return;
				}
				if (message.kind === "hello") {
					socket.send(JSON.stringify({ kind: "watch", workspaceId }));
				} else if (message.kind === "watching") {
					ready++;
				} else if (message.kind === "ping") {
					socket.send(JSON.stringify({ kind: "pong" }));
				}
			});
			socket.on("error", () => {});
			sockets.push(socket);
		}
	}
	const deadline = Date.now() + timeoutMs;
	while (ready < sockets.length && Date.now() < deadline) await sleep(50);
	if (ready < sockets.length) {
		closeAll(sockets);
		throw new Error(
			`Only ${ready} of ${sockets.length} sockets were watching within ${timeoutMs / 1000} s.`,
		);
	}
	return sockets;
}

export function countOpen(sockets) {
	return sockets.filter((s) => s.readyState === WebSocket.OPEN).length;
}

export function closeAll(sockets) {
	for (const socket of sockets) socket.terminate();
}
