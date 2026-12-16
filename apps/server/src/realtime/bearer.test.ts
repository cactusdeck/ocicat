import { connect } from "node:net";
import { apiTokens } from "@ocicat/core";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../testing/bearer";
import {
	bootRealtime,
	flipTask,
	openTask,
	TestSocket,
	waitUntil,
} from "../testing/realtime";

async function refused(
	url: string,
	opts: { cookie?: string; bearer?: string; origin?: string | null },
): Promise<number> {
	try {
		await TestSocket.open(url, opts);
	} catch (err) {
		return (err as { status: number }).status;
	}
	throw new Error("the upgrade was accepted");
}

async function connectToken(
	r: Awaited<ReturnType<typeof bootRealtime>>,
	token: string,
	opts: { watch?: boolean } = {},
) {
	const s = await TestSocket.open(r.wsUrl, { bearer: token, origin: null });
	await s.hello();
	if (opts.watch === false) return s;
	s.send({ kind: "watch", workspaceId: r.ws.id });
	await s.next((m) => m.kind === "watching");
	return s;
}

describe("live connection with a Bearer token", () => {
	it("opens without Origin or cookie and receives the events its person may read", async () => {
		const r = await bootRealtime();
		const tok = await mintToken(r.ana, r.ws.id);
		const s = await connectToken(r, tok.token);
		const task = await openTask(r);
		await flipTask(r, r.open.id, task.id);
		await waitUntil(() => s.eventsOf("task").length > 0);
		expect(r.rt.hub.size()).toBe(1);
	});

	it("a connection counts one hit in the token's 600 a minute, and the 601st is refused (429)", async () => {
		const r = await bootRealtime();
		const tok = await mintToken(r.ana, r.ws.id);
		const c = r.t.client({ origin: null });
		const h = bearer(tok.token);
		for (let i = 0; i < 599; i++)
			expect((await c.get("/workspaces", h)).status).toBe(200);
		// The 600th hit is the socket's own.
		const s = await connectToken(r, tok.token, { watch: false });
		expect((await c.get("/workspaces", h)).status).toBe(429);
		expect(await refused(r.wsUrl, { bearer: tok.token, origin: null })).toBe(
			429,
		);
		s.ws.terminate();
	});

	it("refuses 401 for an unknown, revoked or refresh token, and 400 with cookie + Bearer", async () => {
		const r = await bootRealtime();
		const tok = await mintToken(r.ana, r.ws.id);
		expect(await refused(r.wsUrl, { bearer: "nope", origin: null })).toBe(401);
		expect(
			await refused(r.wsUrl, {
				bearer: "ocicat_ort_abcd1234_xxxxxxxxxxxxxxxx",
				origin: null,
			}),
		).toBe(401);
		expect(
			await refused(r.wsUrl, {
				bearer: tok.token,
				cookie: r.cookieOf(r.ana),
				origin: r.origin,
			}),
		).toBe(400);
		await r.ana.delete(`/tokens/${tok.id}`);
		expect(await refused(r.wsUrl, { bearer: tok.token, origin: null })).toBe(
			401,
		);
		expect(r.rt.hub.size()).toBe(0);
	});

	it("a failed token counts in the address's 60 a minute, shared with the REST API (429 past it)", async () => {
		const r = await bootRealtime();
		const tok = await mintToken(r.ana, r.ws.id);
		// The socket test client connects from 127.0.0.1.
		const rest = r.t.client({ origin: null, ip: "127.0.0.1" });
		const bad = bearer("ocicat_pat_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx");
		for (let i = 0; i < 59; i++)
			expect((await rest.get("/workspaces", bad)).status).toBe(401);
		expect(await refused(r.wsUrl, { bearer: "nope", origin: null })).toBe(401);
		expect(await refused(r.wsUrl, { bearer: "nope", origin: null })).toBe(429);
		expect((await rest.get("/workspaces", bad)).status).toBe(429);
		r.t.clock.now += 61_000;
		const s = await connectToken(r, tok.token, { watch: false });
		s.ws.terminate();
		expect(await refused(r.wsUrl, { bearer: "nope", origin: null })).toBe(401);
	});

	it("a token limited to OPN gets no event of another project", async () => {
		const r = await bootRealtime();
		const web = await r.ana.post<{ id: string }>(
			`/workspaces/${r.ws.id}/projects`,
			{
				name: "Web",
				key: "WEB",
			},
		);
		const tok = await mintToken(r.ana, r.ws.id, { projectIds: [r.open.id] });
		const s = await connectToken(r, tok.token);
		const full = await r.connect(r.ana);
		const mine = await openTask(r);
		const theirs = await r.ana.post<{ id: string }>("/tasks", {
			projectId: web.body.id,
			title: "Web",
		});
		await flipTask(r, r.open.id, mine.id);
		await flipTask(r, web.body.id, theirs.body.id);
		await r.flush(s, full);
		const tasks = s.eventsOf("task");
		expect(tasks.length).toBeGreaterThan(0);
		expect(
			tasks.every((e) => "projectId" in e && e.projectId === r.open.id),
		).toBe(true);
		expect(
			full
				.eventsOf("task")
				.some((e) => "projectId" in e && e.projectId === web.body.id),
		).toBe(true);
	});

	it("the person's notification count reaches a token for every project, never one limited to some", async () => {
		const r = await bootRealtime();
		const limited = await mintToken(r.ana, r.ws.id, {
			projectIds: [r.open.id],
		});
		const all = await mintToken(r.ana, r.ws.id);
		const sl = await connectToken(r, limited.token);
		const sa = await connectToken(r, all.token);
		const browser = await r.connect(r.ana);
		const event = {
			type: "notification" as const,
			workspaceId: r.ws.id,
			unread: 4,
		};
		r.t.ctx.bus.publish([{ event, to: r.admin.userId }]);
		await sa.next((m) => m.kind === "event" && m.event.type === "notification");
		await browser.next(
			(m) => m.kind === "event" && m.event.type === "notification",
		);
		await r.flush(sl);
		expect(sl.eventsOf("notification")).toEqual([]);
	});

	it("revoking the token says bye token and closes only that token's connections", async () => {
		const r = await bootRealtime();
		const a = await mintToken(r.ana, r.ws.id, { name: "A" });
		const b = await mintToken(r.ana, r.ws.id, { name: "B" });
		const sa = await connectToken(r, a.token);
		const sb = await connectToken(r, b.token);
		const cookie = await r.connect(r.ana);
		expect(r.rt.hub.size()).toBe(3);
		expect((await r.ana.delete(`/tokens/${a.id}`)).status).toBe(204);
		await sa.next((m) => m.kind === "bye");
		expect(sa.byes()).toEqual(["token"]);
		expect((await sa.closed()).code).toBe(1000);
		await r.flush(sb, cookie);
		expect(sb.closeInfo).toBeNull();
		expect(cookie.closeInfo).toBeNull();
		expect(r.rt.hub.size()).toBe(2);
	});

	it("revalidation alone (every 60 s) closes a revoked token's connection", async () => {
		const r = await bootRealtime();
		const tok = await mintToken(r.ana, r.ws.id);
		const s = await connectToken(r, tok.token);
		// the revocation happens without any event reaching the hub (as after a restart of the bus)
		// revoked straight in the database: no live event announces it
		await r.t.ctx.db
			.update(apiTokens)
			.set({ revokedAt: r.t.ctx.now() })
			.where(eq(apiTokens.id, tok.id));
		r.rt.hub.revalidate();
		await s.closed();
		expect(s.byes()).toEqual(["token"]);
	});

	it("a connection is bound to the secret it opened with: once the token's secret changes (an OAuth refresh rotates it in place), revalidation closes it", async () => {
		const r = await bootRealtime();
		const tok = await mintToken(r.ana, r.ws.id);
		const s = await connectToken(r, tok.token);
		r.rt.hub.revalidate();
		// Still the same secret: the connection stays.
		await flipTask(r, r.open.id, (await openTask(r)).id);
		await waitUntil(() => s.eventsOf("task").length > 0);
		// Same row, new secret and a later expiry, as a refresh leaves it.
		await r.t.ctx.db
			.update(apiTokens)
			.set({
				hash: "0".repeat(64),
				expiresAt: r.t.ctx.now() + 60 * 60_000,
			})
			.where(eq(apiTokens.id, tok.id));
		r.rt.hub.revalidate();
		await s.closed();
		expect(s.byes()).toEqual(["token"]);
	});

	it("deactivating the person, taking them out of the workspace or expiring the token closes it on revalidation", async () => {
		const r = await bootRealtime();
		const expiring = await mintToken(r.bea.client, r.ws.id, {
			expiresInDays: 7,
			name: "Expiring",
		});
		const s1 = await connectToken(r, expiring.token);
		r.t.ctx.advance(8 * 24 * 60 * 60 * 1000);
		r.rt.hub.revalidate();
		await s1.closed();
		expect(s1.byes()).toEqual(["token"]);

		const r2 = await bootRealtime();
		const t2 = await mintToken(r2.bea.client, r2.ws.id);
		const s2 = await connectToken(r2, t2.token);
		expect(
			(await r2.ana.post(`/admin/users/${r2.bea.user.id}/disable`)).status,
		).toBe(204);
		await s2.closed();
		expect(s2.byes()).toEqual(["token"]);

		const r3 = await bootRealtime();
		const t3 = await mintToken(r3.bea.client, r3.ws.id);
		const s3 = await connectToken(r3, t3.token);
		expect(
			(await r3.ana.delete(`/workspaces/${r3.ws.id}/members/${r3.bea.user.id}`))
				.status,
		).toBe(204);
		await s3.closed();
		expect(s3.byes()).toEqual(["token"]);
	});

	it("watching a workspace the token does not belong to closes with bye access", async () => {
		const r = await bootRealtime();
		const tok = await mintToken(r.ana, r.ws.id);
		const s = await connectToken(r, tok.token, { watch: false });
		s.send({ kind: "watch", workspaceId: "other-space" });
		await s.closed();
		expect(s.byes()).toEqual(["access"]);
	});

	it("cookie connections still need the public Origin", async () => {
		const r = await bootRealtime();
		expect(
			await refused(r.wsUrl, { cookie: r.cookieOf(r.ana), origin: null }),
		).toBe(403);
	});

	it("a token connection that has not sent watch yet is closed at once when its token is revoked", async () => {
		const r = await bootRealtime();
		const tok = await mintToken(r.ana, r.ws.id);
		const s = await connectToken(r, tok.token, { watch: false });
		expect((await r.ana.delete(`/tokens/${tok.id}`)).status).toBe(204);
		await s.closed();
		expect(s.byes()).toEqual(["token"]);
	});

	it("all of a person's token connections share one cap of 10, apart from their tabs (final wave M2)", async () => {
		const r = await bootRealtime();
		const a = await mintToken(r.ana, r.ws.id, { name: "A" });
		const b = await mintToken(r.ana, r.ws.id, { name: "B" });
		const socks = [];
		for (let i = 0; i < 5; i++) socks.push(await connectToken(r, a.token));
		for (let i = 0; i < 5; i++) socks.push(await connectToken(r, b.token));
		// The 11th, with a third token of the same person, is refused: tokens do not multiply the cap.
		const c = await mintToken(r.ana, r.ws.id, { name: "C" });
		const eleventh = await TestSocket.open(r.wsUrl, {
			bearer: c.token,
			origin: null,
		});
		await eleventh.closed();
		expect(eleventh.byes()).toEqual(["limit"]);
		// the person's browser tabs still get their ten
		const tabs = [];
		for (let i = 0; i < 10; i++) tabs.push(await r.connect(r.ana));
		expect(tabs.every((t) => t.closeInfo === null)).toBe(true);
		expect(socks.every((t) => t.closeInfo === null)).toBe(true);
		// Another person's tokens have their own cap.
		const bea = await mintToken(r.bea.client, r.ws.id, { name: "Bea" });
		const fine = await connectToken(r, bea.token);
		expect(fine.closeInfo).toBeNull();
	});

	it("two Authorization headers on the upgrade are refused with 400", async () => {
		const r = await bootRealtime();
		const tok = await mintToken(r.ana, r.ws.id);
		const line = await new Promise<string>((resolve, reject) => {
			const sock = connect(r.port, "127.0.0.1", () =>
				sock.write(
					[
						"GET /api/v1/realtime HTTP/1.1",
						`Host: 127.0.0.1:${r.port}`,
						"Connection: Upgrade",
						"Upgrade: websocket",
						"Sec-WebSocket-Version: 13",
						"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
						`Authorization: Bearer ${tok.token}`,
						`Authorization: Bearer ${tok.token}`,
						"",
						"",
					].join("\r\n"),
				),
			);
			sock.once("data", (d) => {
				resolve(d.toString().split("\r\n")[0] ?? "");
				sock.destroy();
			});
			sock.once("error", reject);
		});
		expect(line).toContain("400");
		expect(r.rt.hub.size()).toBe(0);
	});
});
