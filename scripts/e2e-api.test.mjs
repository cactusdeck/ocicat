import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { request } from "@playwright/test";
import { openApi, withoutTokens } from "../e2e/api.ts";

// The specs' API client (e2e/api.ts): a failed call says which call failed, but never the token
// of a one-time path (an invitation link still works while it sits in test-results or CI logs).

const TOKEN = "TOKEN-CANARIO-7f3-abcdef0123456789";
const ACCEPT = `/invitations/by-token/${TOKEN}/accept`;

/** A server that answers every request with `status` and echoes the path in the body. */
async function serverOf(status) {
	const server = createServer((req, res) => {
		res.writeHead(status, { "content-type": "application/json" });
		res.end(JSON.stringify({ error: { message: `no: ${req.url}` } }));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address();
	return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

async function failureOf(promise) {
	try {
		await promise;
	} catch (error) {
		return String(error?.message ?? error);
	}
	return null;
}

test("a 4xx on a one-time path names the call, not the token", async () => {
	const server = await serverOf(410);
	const api = await openApi({ request }, server.url);
	try {
		const message = await failureOf(api.post(ACCEPT, { name: "Ana" }));
		assert.equal(message === null, false, "the call must fail");
		assert.equal(message.includes(TOKEN), false, "the token must not appear");
		assert.equal(
			message.includes("POST /invitations/by-token/…/accept: 410"),
			true,
			"the call and its status are named",
		);
	} finally {
		await api.dispose();
		server.close();
	}
});

test("a call that cannot connect names the call, not the token", async () => {
	const server = await serverOf(200);
	server.close();
	const api = await openApi({ request }, server.url);
	try {
		const message = await failureOf(api.post(ACCEPT, { name: "Ana" }));
		assert.equal(message === null, false, "the call must fail");
		assert.equal(message.includes(TOKEN), false, "the token must not appear");
		assert.equal(
			message.startsWith("POST /invitations/by-token/…/accept:"),
			true,
		);
	} finally {
		await api.dispose();
	}
});

test("withoutTokens hides every one-time token and keeps the rest", () => {
	const text = `GET /a/by-token/${TOKEN} and http://h/s/by-token/${TOKEN}/accept?x=1`;
	const out = withoutTokens(text);
	assert.equal(out.includes(TOKEN), false, "no token left");
	assert.equal(out, "GET /a/by-token/… and http://h/s/by-token/…/accept?x=1");
	assert.equal(withoutTokens("/workspaces/acme"), "/workspaces/acme");
});
