import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { closeAll, countOpen, openWatchers } from "./rss-sockets.mjs";

const WebSocketServer = createRequire(
	fileURLToPath(new URL("../apps/server/package.json", import.meta.url)),
)("ws").WebSocketServer;

/** A fake realtime endpoint: records what each upgrade carried and what the clients said. */
async function fakeServer({
	closeAfterHello = () => false,
	acknowledge = true,
} = {}) {
	const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
	const seen = { upgrades: [], messages: [] };
	let hellos = 0;
	wss.on("connection", (socket, req) => {
		seen.upgrades.push({
			cookie: req.headers.cookie,
			origin: req.headers.origin,
		});
		const index = hellos++;
		socket.on("message", (data) => {
			const message = JSON.parse(String(data));
			seen.messages.push(message);
			if (acknowledge && message.kind === "watch")
				socket.send(
					JSON.stringify({
						kind: "watching",
						workspaceId: message.workspaceId,
					}),
				);
		});
		socket.send(JSON.stringify({ kind: "hello", protocol: 1 }));
		if (closeAfterHello(index)) setTimeout(() => socket.close(1000), 100);
	});
	await new Promise((resolve) => wss.once("listening", resolve));
	return {
		seen,
		url: `ws://127.0.0.1:${wss.address().port}/api/v1/realtime`,
		stop: () => new Promise((resolve) => wss.close(resolve)),
	};
}

test("opens every socket with its cookie and Origin and sends watch", async () => {
	const server = await fakeServer();
	let sockets = [];
	try {
		sockets = await openWatchers({
			url: server.url,
			origin: "http://localhost:1",
			workspaceId: "w1",
			cookies: ["a=1", "a=2", "a=3"],
			perPerson: 4,
		});
		assert.equal(sockets.length, 12);
		assert.equal(countOpen(sockets), 12);
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(
			server.seen.upgrades.filter((u) => u.cookie === "a=2").length,
			4,
		);
		assert.ok(
			server.seen.upgrades.every((u) => u.origin === "http://localhost:1"),
		);
		assert.equal(
			server.seen.messages.filter(
				(m) => m.kind === "watch" && m.workspaceId === "w1",
			).length,
			12,
		);
	} finally {
		closeAll(sockets);
		await server.stop();
	}
});

test("countOpen does not count sockets the server closed", async () => {
	const server = await fakeServer({ closeAfterHello: (i) => i === 0 });
	let sockets = [];
	try {
		sockets = await openWatchers({
			url: server.url,
			origin: "http://localhost:1",
			workspaceId: "w1",
			cookies: ["a=1"],
			perPerson: 3,
		});
		await new Promise((resolve) => setTimeout(resolve, 400));
		assert.equal(countOpen(sockets), 2);
	} finally {
		closeAll(sockets);
		await server.stop();
	}
});

test("fails when a socket never connects", async () => {
	const server = await fakeServer();
	try {
		await assert.rejects(
			openWatchers({
				url: "ws://127.0.0.1:1/none",
				origin: "http://localhost:1",
				workspaceId: "w1",
				cookies: ["a=1"],
				perPerson: 1,
				timeoutMs: 300,
			}),
			/Only 0 of 1 sockets were watching/,
		);
	} finally {
		await server.stop();
	}
});

test("fails when the server never acknowledges the watch", async () => {
	const server = await fakeServer({ acknowledge: false });
	try {
		await assert.rejects(
			openWatchers({
				url: server.url,
				origin: "http://localhost:1",
				workspaceId: "w1",
				cookies: ["a=1"],
				perPerson: 2,
				timeoutMs: 400,
			}),
			/Only 0 of 2 sockets were watching/,
		);
	} finally {
		await server.stop();
	}
});
