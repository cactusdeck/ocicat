import { COLOR_NAMES, OcicatError } from "@ocicat/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	agentWebhooks,
	apiTokens,
	memberships,
	projectMembers,
	users,
} from "../db/schema";
import { can } from "../policy";
import {
	expectDefined,
	makeAgentWebhook,
	makeApiToken,
	seedMembership,
	seedProject,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { rejection, setupTasks } from "../testing/taskFixtures";
import {
	createAgent,
	createAgentToken,
	disableAgent,
	enableAgent,
	listAgents,
	listAgentTokens,
	listUnattributedAgentTokens,
	revokeAgentToken,
	setAgentWebhook,
	updateAgent,
} from "./agents";
import { removeMember, setUserDisabled } from "./members";
import { authenticateToken, createToken } from "./tokens";

/** A browser session (agents and tokens are managed only from one). */
const as = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
	sessionId: "sess",
});

async function setup() {
	const s = await setupTasks();
	const make = (over: Record<string, unknown> = {}, actor = as(s.ana.id)) =>
		createAgent(s.ctx, actor, {
			workspaceId: s.ws.id,
			name: "Triage bot",
			...over,
		});
	const tokenInput = (over: Record<string, unknown> = {}) => ({
		workspaceId: s.ws.id,
		name: "bot token",
		scope: "write" as const,
		projectIds: null,
		expiresInDays: null,
		...over,
	});
	return { ...s, make, tokenInput };
}

describe("createAgent", () => {
	it("an admin creates an agent: kind agent, no e-mail or password, member role", async () => {
		const { ctx, ana, ws, make } = await setup();
		ctx.published.length = 0;
		const dto = await make({ avatarColor: "violet" });
		expect(dto).toMatchObject({
			name: "Triage bot",
			avatarUrl: null,
			avatarColor: "violet",
			createdAt: ctx.now(),
			disabled: false,
			webhook: null,
			tokens: 0,
		});
		const [row] = await ctx.db.select().from(users).where(eq(users.id, dto.id));
		expect(row).toMatchObject({
			kind: "agent",
			email: null,
			passwordHash: null,
			isInstanceAdmin: false,
			avatarColor: "violet",
		});
		const [m] = await ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.userId, dto.id));
		expect(m).toMatchObject({ workspaceId: ws.id, role: "member" });
		// The admin's language is the agent's (errors for its tokens use it).
		const [admin] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, ana.id));
		expect(row?.locale).toBe(admin?.locale);
		expect(ctx.published.some((p) => p.event.type === "members")).toBe(true);
	});

	it("derives a stable palette colour when none is given", async () => {
		const { make } = await setup();
		const a = await make();
		const b = await make({ name: "Other" });
		expect(COLOR_NAMES).toContain(a.avatarColor);
		expect(COLOR_NAMES).toContain(b.avatarColor);
	});

	it("gives direct access to the listed projects", async () => {
		const { ctx, ws, make, project } = await setup();
		const { project: hidden } = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const dto = await make({ projectIds: [hidden.id, project.id] });
		const grants = await ctx.db
			.select()
			.from(projectMembers)
			.where(eq(projectMembers.userId, dto.id));
		expect(grants.map((g) => g.projectId).sort()).toEqual(
			[hidden.id, project.id].sort(),
		);
		const agent: Actor = { kind: "user", userId: dto.id, via: "web" };
		expect(
			await can(ctx, agent, "project.write", {
				type: "project",
				workspaceId: ws.id,
				projectId: hidden.id,
			}),
		).toBe(true);
	});

	it("a restricted project not listed stays closed to the agent", async () => {
		const { ctx, ws, make } = await setup();
		const { project: hidden } = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const dto = await make();
		const agent: Actor = { kind: "user", userId: dto.id, via: "web" };
		expect(
			await can(ctx, agent, "project.read", {
				type: "project",
				workspaceId: ws.id,
				projectId: hidden.id,
			}),
		).toBe(false);
	});

	it("rejects projects that do not exist or live in another workspace, creating nothing", async () => {
		const { ctx, make } = await setup();
		const other = await seedWorkspace(ctx);
		const { project: foreign } = await seedProject(ctx, {
			workspaceId: other.id,
			key: "OTH",
		});
		for (const projectIds of [["ghost"], [foreign.id]]) {
			const e = await rejection(make({ projectIds }));
			expect(e).toMatchObject({
				code: "validation",
				details: { field: "projectIds" },
			});
		}
		expect(
			await ctx.db.select().from(users).where(eq(users.kind, "agent")),
		).toHaveLength(0);
	});

	it("a member is forbidden, an outsider gets not_found, a token cannot create agents", async () => {
		const { ctx, bob, ws, make } = await setup();
		expect(await rejection(make({}, as(bob.id)))).toMatchObject({
			code: "forbidden",
		});
		const stranger = await seedUser(ctx, { name: "Zed" });
		expect(await rejection(make({}, as(stranger.id)))).toMatchObject({
			code: "not_found",
		});
		const created = await createToken(ctx, as(bob.id), ws.id, {
			workspaceId: ws.id,
			name: "t",
			scope: "write",
			projectIds: null,
			expiresInDays: null,
		});
		const auth = expectDefined(
			await authenticateToken(ctx, created.token, ctx.now()),
		);
		expect(await rejection(make({}, auth.actor))).toMatchObject({
			code: "forbidden",
		});
	});

	it("an admin's token cannot create agents either (tokens do not administer)", async () => {
		const { ctx, ana, ws, make } = await setup();
		const t = await createToken(ctx, as(ana.id), ws.id, {
			workspaceId: ws.id,
			name: "t",
			scope: "write",
			projectIds: null,
			expiresInDays: null,
		});
		const auth = expectDefined(
			await authenticateToken(ctx, t.token, ctx.now()),
		);
		expect(await rejection(make({}, auth.actor))).toMatchObject({
			code: "forbidden",
		});
	});

	it("validates the body (empty name)", async () => {
		const { make } = await setup();
		expect(await rejection(make({ name: "  " }))).toMatchObject({
			code: "validation",
		});
	});
});

describe("updateAgent and listAgents", () => {
	it("renames and recolours; only admins; a person id is not an agent", async () => {
		const { ctx, ana, bob, make } = await setup();
		const dto = await make();
		const out = await updateAgent(ctx, as(ana.id), dto.id, {
			name: "Reviewer",
			avatarColor: "teal",
		});
		expect(out).toMatchObject({ name: "Reviewer", avatarColor: "teal" });
		expect(
			await rejection(updateAgent(ctx, as(bob.id), dto.id, { name: "x" })),
		).toMatchObject({ code: "forbidden" });
		expect(
			await rejection(updateAgent(ctx, as(ana.id), bob.id, { name: "x" })),
		).toMatchObject({ code: "not_found" });
		expect(
			await rejection(updateAgent(ctx, as(ana.id), "ghost", { name: "x" })),
		).toMatchObject({ code: "not_found" });
	});

	it("lists the workspace's agents with live token count and webhook, admins only", async () => {
		const { ctx, ana, bob, ws, make, tokenInput } = await setup();
		const a = await make({ name: "A bot" });
		await make({ name: "B bot" });
		await createAgentToken(ctx, as(ana.id), a.id, tokenInput());
		const dead = await createAgentToken(ctx, as(ana.id), a.id, tokenInput());
		await revokeAgentToken(ctx, as(ana.id), a.id, dead.id);
		await setAgentWebhook(ctx, as(ana.id), a.id, {
			url: "https://hook.example.com/x",
		});
		const list = await listAgents(ctx, as(ana.id), ws.id);
		expect(list.map((x) => x.name)).toEqual(["A bot", "B bot"]);
		expect(list[0]).toMatchObject({
			tokens: 1,
			webhook: { url: "https://hook.example.com/x", lastStatus: null },
		});
		expect(list[1]).toMatchObject({ tokens: 0, webhook: null });
		expect(await rejection(listAgents(ctx, as(bob.id), ws.id))).toMatchObject({
			code: "forbidden",
		});
	});
});

describe("agent tokens", () => {
	it("an admin creates a token whose user is the agent; the same scope rules apply", async () => {
		const { ctx, ana, ws, project, make, tokenInput } = await setup();
		const agent = await make({ projectIds: [project.id] });
		const t = await createAgentToken(
			ctx,
			as(ana.id),
			agent.id,
			tokenInput({ scope: "read", projectIds: [project.id] }),
		);
		expect(t.token).toMatch(/^ocicat_pat_/);
		expect(t.scope).toBe("read");
		const [row] = await ctx.db
			.select()
			.from(apiTokens)
			.where(eq(apiTokens.id, t.id));
		expect(row?.userId).toBe(agent.id);
		// Recorded: disabling the admin who made it revokes it.
		expect(row?.createdBy).toBe(ana.id);
		const auth = expectDefined(
			await authenticateToken(ctx, t.token, ctx.now()),
		);
		expect(auth.actor).toMatchObject({ kind: "user", userId: agent.id });
		// A read token cannot write.
		expect(
			await can(ctx, auth.actor, "project.write", {
				type: "project",
				workspaceId: ws.id,
				projectId: project.id,
			}),
		).toBe(false);
		expect(
			(await listAgentTokens(ctx, as(ana.id), agent.id)).map((x) => x.id),
		).toEqual([t.id]);
	});

	it("projects must be readable by the agent, not by the admin", async () => {
		const { ctx, ana, ws, make, tokenInput } = await setup();
		const { project: hidden } = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const agent = await make();
		const e = await rejection(
			createAgentToken(
				ctx,
				as(ana.id),
				agent.id,
				tokenInput({ projectIds: [hidden.id] }),
			),
		);
		expect(e).toMatchObject({
			code: "validation",
			details: { field: "projectIds" },
		});
	});

	it("an admin disabled while the token is prepared gets nothing", async () => {
		const { ctx, ana, ws, make, tokenInput } = await setup();
		const wsAdmin = await seedUser(ctx, { name: "Wes" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: wsAdmin.id,
			role: "admin",
		});
		const agent = await make();
		// The secret is hashed after the permission check and before the
		// writing transaction: the disable commits in between.
		const realSha = ctx.sha256;
		let disabled = false;
		ctx.sha256 = async (v) => {
			if (!disabled) {
				disabled = true;
				await setUserDisabled(ctx, as(ana.id), wsAdmin.id, true);
			}
			return realSha(v);
		};
		const e = await rejection(
			createAgentToken(ctx, as(wsAdmin.id), agent.id, tokenInput()),
		);
		ctx.sha256 = realSha;
		expect(disabled).toBe(true);
		expect(e).toBeInstanceOf(OcicatError);
		expect(
			await ctx.db
				.select()
				.from(apiTokens)
				.where(eq(apiTokens.userId, agent.id)),
		).toEqual([]);
	});

	it("members and tokens cannot create them; a person id or a disabled agent is refused", async () => {
		const { ctx, ana, bob, make, tokenInput } = await setup();
		const agent = await make();
		expect(
			await rejection(
				createAgentToken(ctx, as(bob.id), agent.id, tokenInput()),
			),
		).toMatchObject({ code: "forbidden" });
		expect(
			await rejection(createAgentToken(ctx, as(ana.id), bob.id, tokenInput())),
		).toMatchObject({ code: "not_found" });
		const own = await createToken(
			ctx,
			as(ana.id),
			tokenInput().workspaceId,
			tokenInput(),
		);
		const auth = expectDefined(
			await authenticateToken(ctx, own.token, ctx.now()),
		);
		expect(
			await rejection(
				createAgentToken(ctx, auth.actor, agent.id, tokenInput()),
			),
		).toMatchObject({ code: "forbidden" });
		await disableAgent(ctx, as(ana.id), agent.id);
		expect(
			await rejection(
				createAgentToken(ctx, as(ana.id), agent.id, tokenInput()),
			),
		).toMatchObject({ code: "validation" });
	});

	it("revokeAgentToken only touches that agent's tokens", async () => {
		const { ctx, ana, make, ws, tokenInput } = await setup();
		const a = await make({ name: "A" });
		const b = await make({ name: "B" });
		const tb = await createAgentToken(ctx, as(ana.id), b.id, tokenInput());
		expect(
			await rejection(revokeAgentToken(ctx, as(ana.id), a.id, tb.id)),
		).toMatchObject({ code: "not_found" });
		const mine = await createToken(ctx, as(ana.id), ws.id, tokenInput());
		expect(
			await rejection(revokeAgentToken(ctx, as(ana.id), a.id, mine.id)),
		).toMatchObject({ code: "not_found" });
		await revokeAgentToken(ctx, as(ana.id), b.id, tb.id);
		expect(await authenticateToken(ctx, tb.token, ctx.now())).toBeNull();
	});
});

describe("disableAgent", () => {
	it("disables, revokes every live token, announces a targeted members event after commit", async () => {
		const { ctx, ana, ws, make, tokenInput } = await setup();
		const agent = await make();
		const t1 = await createAgentToken(ctx, as(ana.id), agent.id, tokenInput());
		const t2 = await createAgentToken(ctx, as(ana.id), agent.id, tokenInput());
		ctx.published.length = 0;
		const out = await disableAgent(ctx, as(ana.id), agent.id);
		expect(out).toMatchObject({ disabled: true, tokens: 0 });
		for (const t of [t1, t2])
			expect(await authenticateToken(ctx, t.token, ctx.now())).toBeNull();
		const rows = await ctx.db
			.select()
			.from(apiTokens)
			.where(eq(apiTokens.userId, agent.id));
		expect(rows.every((r) => r.revokedAt === ctx.now())).toBe(true);
		expect(
			ctx.published.some(
				(p) =>
					p.to === agent.id &&
					p.event.type === "members" &&
					p.event.workspaceId === ws.id,
			),
		).toBe(true);
	});

	it("an agent disabled from the installation's people list keeps its old tokens revoked once enabled again", async () => {
		const { ctx, ana, make, tokenInput } = await setup();
		const agent = await make();
		const t = await createAgentToken(ctx, as(ana.id), agent.id, tokenInput());
		await setUserDisabled(ctx, as(ana.id), agent.id, true);
		await enableAgent(ctx, as(ana.id), agent.id);
		expect(await authenticateToken(ctx, t.token, ctx.now())).toBeNull();
	});

	it("is idempotent, admin only, and a failed call announces nothing", async () => {
		const { ctx, ana, bob, make } = await setup();
		const agent = await make();
		await disableAgent(ctx, as(ana.id), agent.id);
		const [first] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, agent.id));
		ctx.advance(50);
		await disableAgent(ctx, as(ana.id), agent.id);
		const [again] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, agent.id));
		expect(again?.disabledAt).toBe(first?.disabledAt);
		ctx.published.length = 0;
		expect(
			await rejection(disableAgent(ctx, as(bob.id), agent.id)),
		).toMatchObject({
			code: "forbidden",
		});
		expect(
			await rejection(disableAgent(ctx, as(ana.id), bob.id)),
		).toMatchObject({
			code: "not_found",
		});
		expect(ctx.published).toHaveLength(0);
	});
});

describe("setAgentWebhook", () => {
	const URL1 = "https://hook.example.com/a";

	it("creates the webhook, returns a server-made secret once, stores it only encrypted", async () => {
		const { ctx, ana, make } = await setup();
		const agent = await make();
		const out = await setAgentWebhook(ctx, as(ana.id), agent.id, { url: URL1 });
		expect(out.webhook).toEqual({
			url: URL1,
			lastStatus: null,
			lastAt: null,
			allowPrivate: false,
			paused: null,
		});
		const secret = expectDefined(out.secret);
		expect(secret.length).toBeGreaterThanOrEqual(32);
		const [row] = await ctx.db
			.select()
			.from(agentWebhooks)
			.where(eq(agentWebhooks.userId, agent.id));
		expect(row?.secretEnc).not.toContain(secret);
		expect(await ctx.secrets.decrypt(expectDefined(row).secretEnc)).toBe(
			secret,
		);
		// Never in the listing nor the logs.
		expect(
			JSON.stringify(
				await listAgents(
					ctx,
					as(ana.id),
					(
						await ctx.db
							.select()
							.from(memberships)
							.where(eq(memberships.userId, agent.id))
					)[0]?.workspaceId ?? "",
				),
			),
		).not.toContain(secret);
		expect(ctx.warnings.join(" ")).not.toContain(secret);
	});

	it("changing only the url keeps the secret and returns none; rotate returns a new one", async () => {
		const { ctx, ana, make } = await setup();
		const agent = await make();
		const first = await setAgentWebhook(ctx, as(ana.id), agent.id, {
			url: URL1,
		});
		const [before] = await ctx.db.select().from(agentWebhooks);
		const moved = await setAgentWebhook(ctx, as(ana.id), agent.id, {
			url: "https://hook.example.com/b",
		});
		expect(moved.secret).toBeNull();
		expect(moved.webhook?.url).toBe("https://hook.example.com/b");
		const [kept] = await ctx.db.select().from(agentWebhooks);
		expect(kept?.secretEnc).toBe(before?.secretEnc);
		const rotated = await setAgentWebhook(ctx, as(ana.id), agent.id, {
			url: "https://hook.example.com/b",
			rotateSecret: true,
		});
		expect(rotated.secret).not.toBeNull();
		expect(rotated.secret).not.toBe(first.secret);
		const [after] = await ctx.db.select().from(agentWebhooks);
		expect(after?.secretEnc).not.toBe(before?.secretEnc);
	});

	it("a new url forgets the old delivery status and failure count", async () => {
		const { ctx, ana, make } = await setup();
		const agent = await make();
		await makeAgentWebhook(ctx, {
			userId: agent.id,
			lastStatus: 500,
			lastAt: 5,
			failures: 3,
		});
		await setAgentWebhook(ctx, as(ana.id), agent.id, { url: URL1 });
		const [row] = await ctx.db.select().from(agentWebhooks);
		expect(row).toMatchObject({ lastStatus: null, lastAt: null, failures: 0 });
	});

	it("url null removes it; a bad url is a validation error; members are forbidden", async () => {
		const { ctx, ana, bob, make } = await setup();
		const agent = await make();
		await setAgentWebhook(ctx, as(ana.id), agent.id, { url: URL1 });
		const gone = await setAgentWebhook(ctx, as(ana.id), agent.id, {
			url: null,
		});
		expect(gone).toEqual({ webhook: null, secret: null });
		expect(await ctx.db.select().from(agentWebhooks)).toHaveLength(0);
		expect(
			await rejection(
				setAgentWebhook(ctx, as(ana.id), agent.id, { url: "ftp://x.com" }),
			),
		).toMatchObject({ code: "validation" });
		expect(
			await rejection(
				setAgentWebhook(ctx, as(bob.id), agent.id, { url: URL1 }),
			),
		).toMatchObject({ code: "forbidden" });
		expect(
			await rejection(setAgentWebhook(ctx, as(ana.id), bob.id, { url: URL1 })),
		).toMatchObject({ code: "not_found" });
	});

	it("rotateSecret without a webhook still creates one with a secret only when a url is given", async () => {
		const { ctx, ana, make } = await setup();
		const agent = await make();
		const out = await setAgentWebhook(ctx, as(ana.id), agent.id, {
			url: URL1,
			rotateSecret: true,
		});
		expect(out.secret).not.toBeNull();
		const none = await setAgentWebhook(ctx, as(ana.id), agent.id, {
			url: null,
			rotateSecret: true,
		});
		expect(none.secret).toBeNull();
	});
});

describe("fix round 1", () => {
	const URL1 = "https://hook.example.com/a";

	it("moving the webhook clears the local-network mark; keeping the url keeps it", async () => {
		const { ctx, ana, make } = await setup();
		const agent = await make();
		await makeAgentWebhook(ctx, {
			userId: agent.id,
			url: URL1,
			allowPrivate: true,
		});
		await setAgentWebhook(ctx, as(ana.id), agent.id, { url: URL1 });
		expect((await ctx.db.select().from(agentWebhooks))[0]?.allowPrivate).toBe(
			true,
		);
		await setAgentWebhook(ctx, as(ana.id), agent.id, {
			url: "http://10.0.0.5/hook",
		});
		expect((await ctx.db.select().from(agentWebhooks))[0]?.allowPrivate).toBe(
			false,
		);
	});

	async function adminToken(s: Awaited<ReturnType<typeof setup>>) {
		const t = await createToken(s.ctx, as(s.ana.id), s.ws.id, s.tokenInput());
		return expectDefined(await authenticateToken(s.ctx, t.token, s.ctx.now()))
			.actor;
	}

	it("setAgentWebhook and disableAgent refuse a token actor (even an admin's) and a non-admin", async () => {
		const s = await setup();
		const agent = await s.make();
		const tok = await adminToken(s);
		for (const actor of [tok, as(s.bob.id)]) {
			expect(
				await rejection(setAgentWebhook(s.ctx, actor, agent.id, { url: URL1 })),
			).toMatchObject({ code: "forbidden" });
			expect(
				await rejection(disableAgent(s.ctx, actor, agent.id)),
			).toMatchObject({ code: "forbidden" });
			expect(
				await rejection(enableAgent(s.ctx, actor, agent.id)),
			).toMatchObject({ code: "forbidden" });
		}
		expect(await ctx_disabled(s.ctx, agent.id)).toBe(false);
	});

	async function ctx_disabled(
		ctx: Awaited<ReturnType<typeof setup>>["ctx"],
		id: string,
	) {
		const [r] = await ctx.db.select().from(users).where(eq(users.id, id));
		return r?.disabledAt !== null;
	}

	it("enableAgent re-enables it, keeps old tokens revoked, allows new ones, is idempotent", async () => {
		const { ctx, ana, ws, make, tokenInput } = await setup();
		const agent = await make();
		const old = await createAgentToken(ctx, as(ana.id), agent.id, tokenInput());
		await disableAgent(ctx, as(ana.id), agent.id);
		ctx.published.length = 0;
		const out = await enableAgent(ctx, as(ana.id), agent.id);
		expect(out).toMatchObject({ disabled: false, tokens: 0 });
		expect(
			ctx.published.some(
				(p) =>
					p.to === agent.id &&
					p.event.type === "members" &&
					p.event.workspaceId === ws.id,
			),
		).toBe(true);
		expect(await authenticateToken(ctx, old.token, ctx.now())).toBeNull();
		const fresh = await createAgentToken(
			ctx,
			as(ana.id),
			agent.id,
			tokenInput(),
		);
		expect(await authenticateToken(ctx, fresh.token, ctx.now())).not.toBeNull();
		ctx.published.length = 0;
		await enableAgent(ctx, as(ana.id), agent.id);
		expect(ctx.published).toHaveLength(0);
	});

	it("removing an agent from the workspace revokes its tokens; it then vanishes from listAgents and answers not_found", async () => {
		const { ctx, ana, ws, make, tokenInput } = await setup();
		const agent = await make();
		const t = await createAgentToken(ctx, as(ana.id), agent.id, tokenInput());
		await removeMember(ctx, as(ana.id), ws.id, agent.id);
		const [row] = await ctx.db
			.select()
			.from(apiTokens)
			.where(eq(apiTokens.id, t.id));
		expect(row?.revokedAt).toBe(ctx.now());
		expect(await authenticateToken(ctx, t.token, ctx.now())).toBeNull();
		expect(await listAgents(ctx, as(ana.id), ws.id)).toHaveLength(0);
		expect(
			await rejection(disableAgent(ctx, as(ana.id), agent.id)),
		).toMatchObject({ code: "not_found" });
	});
});

describe("agent tokens without a recorded creator", () => {
	async function legacy() {
		const s = await setup();
		const { ctx, ana, bob, ws, make, tokenInput } = s;
		const ada = await make({ name: "Ada" });
		const zed = await make({ name: "Zed" });
		const now = ctx.now();
		const old = (userId: string, over: Record<string, unknown> = {}) =>
			makeApiToken(ctx, {
				userId,
				workspaceId: ws.id,
				createdAt: now - 1000,
				...over,
			});
		const live = await old(ada.id, { name: "old ada" });
		const forever = await old(zed.id, {
			name: "old zed",
			createdAt: now - 500,
			expiresAt: now + 1,
		});
		await old(ada.id, { revokedAt: now - 1 });
		await old(ada.id, { expiresAt: now - 1 });
		// A person's own old token is not an agent's.
		await old(bob.id);
		// A token made now records its creator.
		await createAgentToken(ctx, as(ana.id), ada.id, tokenInput());
		// Another workspace's agent.
		const other = await seedWorkspace(ctx);
		const far = await seedUser(ctx, { kind: "agent", email: null });
		await seedMembership(ctx, { workspaceId: other.id, userId: far.id });
		await makeApiToken(ctx, { userId: far.id, workspaceId: other.id });
		return { ...s, ada, zed, live, forever };
	}

	it("lists only the live tokens of this workspace's agents with no creator, oldest first", async () => {
		const { ctx, ana, ws, ada, zed, live, forever } = await legacy();
		const list = await listUnattributedAgentTokens(ctx, as(ana.id), ws.id);
		expect(list.map((x) => [x.id, x.agentId, x.agentName])).toEqual([
			[live.id, ada.id, "Ada"],
			[forever.id, zed.id, "Zed"],
		]);
		expect(list[0]).toMatchObject({ name: "old ada", revokedAt: null });
	});

	it("is for the workspace's admins in a browser session only", async () => {
		const { ctx, ana, bob, ws } = await legacy();
		expect(
			await rejection(listUnattributedAgentTokens(ctx, as(bob.id), ws.id)),
		).toMatchObject({ code: "forbidden" });
		const own = await createToken(ctx, as(ana.id), ws.id, {
			workspaceId: ws.id,
			name: "mine",
			scope: "write",
			projectIds: null,
			expiresInDays: null,
		});
		const auth = expectDefined(
			await authenticateToken(ctx, own.token, ctx.now()),
		);
		expect(
			await rejection(listUnattributedAgentTokens(ctx, auth.actor, ws.id)),
		).toMatchObject({ code: "forbidden" });
	});

	it("revoking one through the agent's tokens records it and drops it from the list", async () => {
		const { ctx, ana, ws, ada, live, forever } = await legacy();
		const events: string[] = [];
		ctx.hooks.adminEvents = [
			async (a) => void events.push(`${a.event.kind}:${a.event.targetId}`),
		];
		await revokeAgentToken(ctx, as(ana.id), ada.id, live.id);
		expect(events).toEqual([`token.revoked:${live.id}`]);
		expect(
			(await listUnattributedAgentTokens(ctx, as(ana.id), ws.id)).map(
				(x) => x.id,
			),
		).toEqual([forever.id]);
	});
});
