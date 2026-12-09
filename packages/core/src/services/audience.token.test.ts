import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ActorToken } from "../ctx";
import { apiTokens, memberships, users } from "../db/schema";
import { makeApiToken, seedProject } from "../testing/fixtures";
import { setupTasks } from "../testing/taskFixtures";
import { createAudience } from "./realtime";
import { authenticateToken } from "./tokens";

const base = { actorId: null, at: 1 };
const task = (ws: string, projectId: string): LiveEvent => ({
	type: "task",
	op: "updated",
	workspaceId: ws,
	projectId,
	taskId: "t",
	ref: "X-1",
	...base,
});

async function world() {
	const w = await setupTasks();
	const { ctx, ana, ws, project: pul } = w;
	const web = (await seedProject(ctx, { workspaceId: ws.id, key: "WEB" }))
		.project;
	const raw = `ocicat_pat_abcd1234_${"k".repeat(32)}`;
	const row = await makeApiToken(ctx, {
		userId: ana.id,
		workspaceId: ws.id,
		prefix: "abcd1234",
		hash: await ctx.sha256(raw),
		projectIds: JSON.stringify([pul.id]),
	});
	const info: ActorToken = {
		id: row.id,
		workspaceId: ws.id,
		scope: "write",
		projectIds: [pul.id],
		clientName: null,
	};
	return { ...w, web, row, raw, info };
}

describe("Audience with a scoped token", () => {
	it("a token limited to PUL receives PUL events and not WEB events; the same person without token gets both", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		expect(
			await aud.canReceive(w.ana.id, task(w.ws.id, w.project.id), w.info),
		).toBe(true);
		expect(
			await aud.canReceive(w.ana.id, task(w.ws.id, w.web.id), w.info),
		).toBe(false);
		expect(await aud.canReceive(w.ana.id, task(w.ws.id, w.web.id))).toBe(true);
		expect(await aud.canReceive(w.ana.id, task(w.ws.id, w.project.id))).toBe(
			true,
		);
	});

	it("project-scoped views/comments/project events follow the list; workspace-wide labels and members still reach it", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		const group = (
			type: "labels" | "views" | "members",
			projectId: string | null,
		): LiveEvent => ({
			type,
			workspaceId: w.ws.id,
			projectId,
			...base,
		});
		expect(
			await aud.canReceive(w.ana.id, group("views", w.web.id), w.info),
		).toBe(false);
		expect(
			await aud.canReceive(w.ana.id, group("views", w.project.id), w.info),
		).toBe(true);
		expect(await aud.canReceive(w.ana.id, group("views", null), w.info)).toBe(
			true,
		);
		expect(await aud.canReceive(w.ana.id, group("labels", null), w.info)).toBe(
			true,
		);
		expect(await aud.canReceive(w.ana.id, group("members", null), w.info)).toBe(
			true,
		);
		expect(
			await aud.canReceive(
				w.ana.id,
				{
					type: "comments",
					workspaceId: w.ws.id,
					projectId: w.web.id,
					taskId: "t",
					ref: "X-1",
					...base,
				},
				w.info,
			),
		).toBe(false);
	});

	it("canSee and resolveScope are narrowed too", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		expect(await aud.canSee(w.ana.id, w.ws.id, w.web.id, w.info)).toBe(false);
		expect(await aud.canSee(w.ana.id, w.ws.id, w.project.id, w.info)).toBe(
			true,
		);
		expect(await aud.canSee(w.ana.id, w.ws.id, w.web.id)).toBe(true);
		expect(
			await aud.resolveScope(
				w.ana.id,
				w.ws.id,
				{ projectId: w.web.id },
				w.info,
			),
		).toBeNull();
		expect(
			await aud.resolveScope(
				w.ana.id,
				w.ws.id,
				{ projectId: w.project.id },
				w.info,
			),
		).toMatchObject({
			projectId: w.project.id,
		});
	});

	it("the cache never mixes a token with the person's session or with another token", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		await aud.canSee(w.ana.id, w.ws.id, w.web.id, w.info);
		expect(await aud.canSee(w.ana.id, w.ws.id, w.web.id)).toBe(true);
		const wide: ActorToken = { ...w.info, id: "tok-wide", projectIds: null };
		expect(await aud.canSee(w.ana.id, w.ws.id, w.web.id, wide)).toBe(true);
		expect(await aud.canSee(w.ana.id, w.ws.id, w.web.id, w.info)).toBe(false);
		expect(aud.size()).toBe(3);
		aud.forget(w.ana.id, w.ws.id);
		expect(aud.size()).toBe(0);
	});

	it("a token of another workspace receives nothing here, even for a person in both", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		const foreign: ActorToken = { ...w.info, workspaceId: "other-ws" };
		expect(
			await aud.canReceive(w.ana.id, task(w.ws.id, w.project.id), foreign),
		).toBe(false);
		expect(await aud.canSee(w.ana.id, w.ws.id, w.project.id, foreign)).toBe(
			false,
		);
	});

	it("an access event (members) clears the token entries of the workspace too", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		await aud.canSee(w.ana.id, w.ws.id, w.project.id, w.info);
		await aud.canSee(w.ana.id, w.ws.id, w.project.id);
		aud.observe({
			type: "members",
			workspaceId: w.ws.id,
			projectId: null,
			...base,
		});
		expect(aud.size()).toBe(0);
	});
});

describe("Audience.stillAllowed with a token (no session)", () => {
	it("true while the token is live, in its workspace and its person reads it", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		expect(await aud.stillAllowed(w.ana.id, w.ws.id, null, w.info)).toBe(true);
	});

	it("false when revoked, expired, disabled person, removed from the workspace, other workspace or unknown", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		const ok = () => aud.stillAllowed(w.ana.id, w.ws.id, null, w.info);
		await w.ctx.db
			.update(users)
			.set({ disabledAt: 1 })
			.where(eq(users.id, w.ana.id));
		expect(await ok()).toBe(false);
		await w.ctx.db
			.update(users)
			.set({ disabledAt: null })
			.where(eq(users.id, w.ana.id));
		expect(await ok()).toBe(true);
		expect(
			await aud.stillAllowed(w.ana.id, w.ws.id, null, {
				...w.info,
				workspaceId: "other",
			}),
		).toBe(false);
		expect(
			await aud.stillAllowed(w.ana.id, w.ws.id, null, {
				...w.info,
				id: "ghost",
			}),
		).toBe(false);
		await w.ctx.db
			.update(apiTokens)
			.set({ expiresAt: w.ctx.now() + 10 })
			.where(eq(apiTokens.id, w.row.id));
		expect(await ok()).toBe(true);
		w.ctx.advance(10);
		expect(await ok()).toBe(false);
		await w.ctx.db
			.update(apiTokens)
			.set({ expiresAt: null, revokedAt: w.ctx.now() })
			.where(eq(apiTokens.id, w.row.id));
		expect(await ok()).toBe(false);
		await w.ctx.db
			.update(apiTokens)
			.set({ revokedAt: null })
			.where(eq(apiTokens.id, w.row.id));
		expect(await ok()).toBe(true);
		await w.ctx.db.delete(memberships).where(eq(memberships.userId, w.ana.id));
		expect(await ok()).toBe(false);
	});

	it("a token of another person never validates this person", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		expect(await aud.stillAllowed(w.bob.id, w.ws.id, null, w.info)).toBe(false);
	});

	it("without token and without session it is false", async () => {
		const w = await world();
		const aud = createAudience(w.ctx);
		expect(await aud.stillAllowed(w.ana.id, w.ws.id, null)).toBe(false);
	});

	it("the actor authenticateToken builds feeds the audience the same way", async () => {
		const w = await world();
		const got = await authenticateToken(w.ctx, w.raw, w.ctx.now());
		const token = got?.actor.kind === "user" ? got.actor.token : undefined;
		expect(token).toBeDefined();
		const aud = createAudience(w.ctx);
		expect(await aud.canSee(w.ana.id, w.ws.id, w.web.id, token)).toBe(false);
		expect(await aud.canSee(w.ana.id, w.ws.id, w.project.id, token)).toBe(true);
	});
});
