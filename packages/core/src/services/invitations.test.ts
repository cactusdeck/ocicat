import type { OcicatError } from "@ocicat/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { Actor } from "../ctx";
import {
	instanceSettings,
	invitations,
	memberships,
	sessions,
	teamMembers,
	users,
} from "../db/schema";
import {
	expectDefined,
	invitationLink,
	seedInvitation,
	seedMembership,
	seedSetup,
	seedTeam,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { resolveSession } from "./auth";
import {
	acceptInvitation,
	createInvitation,
	listInvitations,
	previewInvitation,
	revokeInvitation,
} from "./invitations";
import { removeMember, setUserDisabled, updateMember } from "./members";
import { deleteTeam } from "./teams";

const DAY = 24 * 60 * 60 * 1000;
const PW = "a long enough password";
const tokenFrom = (url: string) =>
	expectDefined(url.split("/invite/")[1], "invite token");
const linkOf = invitationLink;
const userActor = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
});

async function setupAdmin(ctx: TestCtx) {
	const s = await seedSetup(ctx);
	return {
		admin: userActor(s.user.id),
		adminId: s.user.id,
		ws: s.workspace,
	};
}

async function expectError(p: Promise<unknown>, code: string) {
	const err = await p.then(
		() => null,
		(e: unknown) => e as { code: string; details?: Record<string, unknown> },
	);
	expect(err?.code).toBe(code);
	return err;
}

describe("createInvitation", () => {
	it("creates an email invitation, mails it in the inviter's locale", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const res = await createInvitation(ctx, admin, ws.id, {
			email: "Ana2@Team.com",
			role: "member",
			teamIds: [],
		});
		expect(res.emailed).toBe(true);
		expect(res.url).toBeNull();
		expect(res.invitation.email).toBe("ana2@team.com");
		expect(res.invitation.expiresAt).toBe(ctx.now() + 7 * DAY);
		await Promise.resolve();
		expect(ctx.sent).toHaveLength(1);
		const mail = expectDefined(ctx.sent[0]);
		expect(mail.to).toBe("ana2@team.com");
		expect(mail.subject).toBe("Ana te invitó a Team Acme en Ocicat");
		const link = linkOf(ctx, res);
		expect(link).toMatch(/^https:\/\/ocicat\.test\/invite\/.+/);
		expect(mail.html).toContain(link);
	});

	it("the mail is the installation's branded layout, with the link as its button", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		await ctx.db
			.update(instanceSettings)
			.set({ value: "Acme <HQ>" })
			.where(eq(instanceSettings.key, "instance_name"));
		const res = await createInvitation(ctx, admin, ws.id, {
			email: "ana2@team.com",
			role: "member",
			teamIds: [],
		});
		const mail = expectDefined(ctx.sent[0]);
		expect(mail.html).toContain("Acme &lt;HQ&gt;");
		const link = linkOf(ctx, res);
		expect(mail.html).toContain(`href="${link}"`);
		expect(mail.html).toContain("Enviado con Ocicat");
		expect(mail.text).toContain("Enviado con Ocicat");
		expect(mail.text.match(/https:\/\/\S+/)?.[0]).toBe(link);
	});

	it("stores only the token hash", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const res = await createInvitation(ctx, admin, ws.id, {
			role: "member",
			teamIds: [],
		});
		const [row] = await ctx.db.select().from(invitations);
		expect(row?.tokenHash).toBe(await ctx.sha256(tokenFrom(linkOf(ctx, res))));
		expect(JSON.stringify(row)).not.toContain(tokenFrom(linkOf(ctx, res)));
	});

	it("uses English when the inviter's locale is en", async () => {
		const ctx = await createTestCtx();
		const admin = await seedUser(ctx, { locale: "en", name: "Luz" });
		const ws = await seedWorkspace(ctx, { name: "Casa" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: admin.id,
			role: "admin",
		});
		await createInvitation(ctx, userActor(admin.id), ws.id, {
			email: "x@y.co",
			role: "member",
			teamIds: [],
		});
		expect(expectDefined(ctx.sent[0]).subject).toBe(
			"Luz invited you to Casa on Ocicat",
		);
	});

	it("never hands the link of a mailed invitation back to whoever invites: only the mail has it", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const res = await createInvitation(ctx, admin, ws.id, {
			email: "x@y.co",
			role: "member",
			teamIds: [],
		});
		expect(res.emailed).toBe(true);
		expect(res.url).toBeNull();
		expect(JSON.stringify(res)).not.toContain("/invite/");
		expect(expectDefined(ctx.sent[0]).text).toMatch(
			/https:\/\/ocicat\.test\/invite\/\S+/,
		);
	});

	it("hands the link back when the mail did not go out or there is no address", async () => {
		const ctx = await createTestCtx({ mailer: null });
		const { admin, ws } = await setupAdmin(ctx);
		for (const email of ["x@y.co", undefined]) {
			const res = await createInvitation(ctx, admin, ws.id, {
				...(email ? { email } : {}),
				role: "member",
				teamIds: [],
			});
			expect(res.emailed).toBe(false);
			expect(res.url).toMatch(/^https:\/\/ocicat\.test\/invite\/.+/);
		}
	});

	it("without a mailer: emailed false", async () => {
		const ctx = await createTestCtx({ mailer: null });
		const { admin, ws } = await setupAdmin(ctx);
		const res = await createInvitation(ctx, admin, ws.id, {
			email: "x@y.co",
			role: "member",
			teamIds: [],
		});
		expect(res.emailed).toBe(false);
		expect(res.invitation.id).toBeTruthy();
		const [row] = await ctx.db.select().from(invitations);
		expect(row?.emailedAt).toBeNull();
	});

	it("notes when the mail went out (emailed_at), after the send", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const res = await createInvitation(ctx, admin, ws.id, {
			email: "x@y.co",
			role: "member",
			teamIds: [],
		});
		expect(res.emailed).toBe(true);
		const [row] = await ctx.db.select().from(invitations);
		expect(row?.emailedAt).toBe(ctx.now());
	});

	it("a mailer without a configuration in force sends nothing: emailed false", async () => {
		const sent: unknown[] = [];
		const ctx = await createTestCtx({
			mailer: {
				send: async (msg) => {
					sent.push(msg);
				},
				ready: async () => false,
			},
		});
		const { admin, ws } = await setupAdmin(ctx);
		const res = await createInvitation(ctx, admin, ws.id, {
			email: "x@y.co",
			role: "member",
			teamIds: [],
		});
		expect(res.emailed).toBe(false);
		expect(sent).toHaveLength(0);
	});

	it("a throwing mailer still creates the invitation, emailed false", async () => {
		const ctx = await createTestCtx({
			mailer: {
				send: async () => {
					throw new Error("smtp down");
				},
				ready: async () => true,
			},
		});
		const { admin, ws } = await setupAdmin(ctx);
		const res = await createInvitation(ctx, admin, ws.id, {
			email: "x@y.co",
			role: "member",
			teamIds: [],
		});
		expect(res.emailed).toBe(false);
		expect(await listInvitations(ctx, admin, ws.id)).toHaveLength(1);
	});

	it("a mailer that never answers times out after 10s: emailed false, invitation valid", async () => {
		vi.useFakeTimers();
		try {
			let onSend: () => void = () => {};
			const called = new Promise<void>((r) => {
				onSend = r;
			});
			const ctx = await createTestCtx({
				mailer: {
					send: () => {
						onSend();
						return new Promise(() => {});
					},
					ready: async () => true,
				},
			});
			const { admin, ws } = await setupAdmin(ctx);
			const p = createInvitation(ctx, admin, ws.id, {
				email: "x@y.co",
				role: "member",
				teamIds: [],
			});
			await called;
			await vi.advanceTimersByTimeAsync(10_001);
			const res = await p;
			expect(res.emailed).toBe(false);
			await previewInvitation(ctx, tokenFrom(linkOf(ctx, res)));
		} finally {
			vi.useRealTimers();
		}
	});

	it("a plain member cannot invite", async () => {
		const ctx = await createTestCtx();
		const { ws } = await setupAdmin(ctx);
		const m = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: ws.id, userId: m.id });
		await expectError(
			createInvitation(ctx, userActor(m.id), ws.id, {
				role: "member",
				teamIds: [],
			}),
			"forbidden",
		);
	});

	it("rejects teams of another workspace and teams for guests", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const other = await seedWorkspace(ctx);
		const foreign = await seedTeam(ctx, { workspaceId: other.id });
		const own = await seedTeam(ctx, { workspaceId: ws.id });
		const e = await expectError(
			createInvitation(ctx, admin, ws.id, {
				role: "member",
				teamIds: [foreign.id],
			}),
			"validation",
		);
		expect(e?.details?.field).toBe("teamIds");
		const g = await expectError(
			createInvitation(ctx, admin, ws.id, { role: "guest", teamIds: [own.id] }),
			"validation",
		);
		expect(g?.details?.field).toBe("teamIds");
	});

	it("inviting an existing member is a conflict", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		await expectError(
			createInvitation(ctx, admin, ws.id, {
				email: "ANA@team.com",
				role: "member",
				teamIds: [],
			}),
			"conflict",
		);
	});

	it("re-inviting a pending email replaces the old invitation", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const input = { email: "new@y.co", role: "member" as const, teamIds: [] };
		const first = await createInvitation(ctx, admin, ws.id, input);
		const firstLink = linkOf(ctx, first);
		const second = await createInvitation(ctx, admin, ws.id, input);
		const list = await listInvitations(ctx, admin, ws.id);
		expect(list.map((i) => i.id)).toEqual([second.invitation.id]);
		await expectError(previewInvitation(ctx, tokenFrom(firstLink)), "expired");
		await previewInvitation(ctx, tokenFrom(linkOf(ctx, second)));
	});

	it("unknown workspace is not_found", async () => {
		const ctx = await createTestCtx();
		const { admin } = await setupAdmin(ctx);
		await expectError(
			createInvitation(ctx, admin, "nope", { role: "member", teamIds: [] }),
			"not_found",
		);
	});
});

describe("listInvitations / revokeInvitation", () => {
	it("lists only pending ones, newest first", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const a = await createInvitation(ctx, admin, ws.id, {
			email: "a@y.co",
			role: "member",
			teamIds: [],
		});
		ctx.advance(1000);
		const b = await createInvitation(ctx, admin, ws.id, {
			role: "guest",
			teamIds: [],
		});
		ctx.advance(1000);
		const c = await createInvitation(ctx, admin, ws.id, {
			email: "c@y.co",
			role: "member",
			teamIds: [],
		});
		await revokeInvitation(ctx, admin, c.invitation.id);
		expect((await listInvitations(ctx, admin, ws.id)).map((i) => i.id)).toEqual(
			[b.invitation.id, a.invitation.id],
		);
		await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, a)), {
			name: "A",
			password: PW,
		});
		expect((await listInvitations(ctx, admin, ws.id)).map((i) => i.id)).toEqual(
			[b.invitation.id],
		);
		ctx.advance(8 * DAY);
		expect(await listInvitations(ctx, admin, ws.id)).toEqual([]);
	});

	it("open links stay listed after being used", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const o = await createInvitation(ctx, admin, ws.id, {
			role: "member",
			teamIds: [],
		});
		await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, o)), {
			email: "q@y.co",
			name: "Q",
			password: PW,
		});
		expect(await listInvitations(ctx, admin, ws.id)).toHaveLength(1);
	});

	it("members cannot list or revoke; unknown id is not_found", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const m = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: ws.id, userId: m.id });
		const inv = await createInvitation(ctx, admin, ws.id, {
			role: "member",
			teamIds: [],
		});
		await expectError(
			listInvitations(ctx, userActor(m.id), ws.id),
			"forbidden",
		);
		await expectError(
			revokeInvitation(ctx, userActor(m.id), inv.invitation.id),
			"forbidden",
		);
		await expectError(revokeInvitation(ctx, admin, "nope"), "not_found");
		await expectError(
			revokeInvitation(ctx, userActor(m.id), "nope"),
			"not_found",
		);
	});

	it("an admin of another workspace gets not_found", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const inv = await createInvitation(ctx, admin, ws.id, {
			role: "member",
			teamIds: [],
		});
		const other = await seedUser(ctx);
		const ows = await seedWorkspace(ctx);
		await seedMembership(ctx, {
			workspaceId: ows.id,
			userId: other.id,
			role: "admin",
		});
		await expectError(
			revokeInvitation(ctx, userActor(other.id), inv.invitation.id),
			"not_found",
		);
	});
});

describe("previewInvitation", () => {
	it("describes the invitation and whether the account exists", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const u = await seedUser(ctx, { email: "bob@y.co" });
		const withAcct = await createInvitation(ctx, admin, ws.id, {
			email: "bob@y.co",
			role: "member",
			teamIds: [],
		});
		expect(
			await previewInvitation(ctx, tokenFrom(linkOf(ctx, withAcct))),
		).toEqual({
			workspaceName: "Team Acme",
			inviterName: "Ana",
			email: u.email,
			role: "member",
			accountExists: true,
		});
		const open = await createInvitation(ctx, admin, ws.id, {
			role: "guest",
			teamIds: [],
		});
		expect(
			await previewInvitation(ctx, tokenFrom(linkOf(ctx, open))),
		).toMatchObject({
			email: null,
			role: "guest",
			accountExists: false,
		});
	});

	it("invented, revoked, used and expired tokens are each expired", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const msg =
			"Esta invitación ya no sirve. Pide una nueva a quien administra tu Ocicat.";
		const acceptInput = { name: "Z", password: PW };
		const bad = await expectError(
			previewInvitation(ctx, "invented"),
			"expired",
		);
		expect((bad as unknown as OcicatError).text.es).toBe(msg);
		await expectError(
			acceptInvitation(ctx, null, "invented", acceptInput),
			"expired",
		);

		const mk = (email: string) =>
			createInvitation(ctx, admin, ws.id, {
				email,
				role: "member",
				teamIds: [],
			});
		const old = await mk("o@y.co");
		const rev = await mk("r@y.co");
		const used = await mk("u@y.co");
		const live = await mk("l@y.co");
		await revokeInvitation(ctx, admin, rev.invitation.id);
		await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, used)), {
			name: "U",
			password: PW,
		});
		// Before any time passes: revoked and used are already dead, live is not.
		for (const r of [rev, used]) {
			await expectError(
				previewInvitation(ctx, tokenFrom(linkOf(ctx, r))),
				"expired",
			);
			await expectError(
				acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, r)), acceptInput),
				"expired",
			);
		}
		await previewInvitation(ctx, tokenFrom(linkOf(ctx, old)));
		await previewInvitation(ctx, tokenFrom(linkOf(ctx, live)));
		ctx.advance(8 * DAY);
		for (const r of [old, live]) {
			await expectError(
				previewInvitation(ctx, tokenFrom(linkOf(ctx, r))),
				"expired",
			);
			await expectError(
				acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, r)), acceptInput),
				"expired",
			);
		}
	});
});

describe("invitations die with their creator's invite right", () => {
	async function withCreatorAdmin() {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const creator = await seedUser(ctx, { email: "boss@y.co", name: "Boss" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: creator.id,
			role: "admin",
		});
		const mk = (email?: string) =>
			createInvitation(ctx, userActor(creator.id), ws.id, {
				email,
				role: "member",
				teamIds: [],
			});
		return { ctx, admin, ws, creator, mk };
	}
	const accept = { email: "alt@y.co", name: "Alt", password: PW };

	it("still admin: preview, list and accept work", async () => {
		const { ctx, admin, ws, mk } = await withCreatorAdmin();
		const inv = await mk();
		await previewInvitation(ctx, tokenFrom(linkOf(ctx, inv)));
		expect(await listInvitations(ctx, admin, ws.id)).toHaveLength(1);
		await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, inv)), accept);
	});

	const cases: [
		string,
		(c: Awaited<ReturnType<typeof withCreatorAdmin>>) => Promise<unknown>,
	][] = [
		["removed", (c) => removeMember(c.ctx, c.admin, c.ws.id, c.creator.id)],
		[
			"demoted",
			(c) =>
				updateMember(c.ctx, c.admin, c.ws.id, c.creator.id, { role: "member" }),
		],
		["disabled", (c) => setUserDisabled(c.ctx, c.admin, c.creator.id, true)],
	];
	for (const [label, act] of cases) {
		it(`creator ${label}: preview, list and accept are expired`, async () => {
			const c = await withCreatorAdmin();
			const byEmail = await c.mk("alt@y.co");
			const open = await c.mk();
			await act(c);
			for (const inv of [byEmail, open]) {
				await expectError(
					previewInvitation(c.ctx, tokenFrom(linkOf(c.ctx, inv))),
					"expired",
				);
				await expectError(
					acceptInvitation(c.ctx, null, tokenFrom(linkOf(c.ctx, inv)), accept),
					"expired",
				);
			}
			expect(await listInvitations(c.ctx, c.admin, c.ws.id)).toEqual([]);
			expect(
				await c.ctx.db.select().from(users).where(eq(users.email, "alt@y.co")),
			).toHaveLength(0);
		});
	}

	it("creator disabled and enabled again: the invitations stay dead, new ones work", async () => {
		const c = await withCreatorAdmin();
		const byEmail = await c.mk("alt@y.co");
		const open = await c.mk();
		await setUserDisabled(c.ctx, c.admin, c.creator.id, true);
		await setUserDisabled(c.ctx, c.admin, c.creator.id, false);
		for (const inv of [byEmail, open]) {
			await expectError(
				previewInvitation(c.ctx, tokenFrom(linkOf(c.ctx, inv))),
				"expired",
			);
			await expectError(
				acceptInvitation(c.ctx, null, tokenFrom(linkOf(c.ctx, inv)), accept),
				"expired",
			);
		}
		expect(await listInvitations(c.ctx, c.admin, c.ws.id)).toEqual([]);
		const fresh = await c.mk();
		await acceptInvitation(
			c.ctx,
			null,
			tokenFrom(linkOf(c.ctx, fresh)),
			accept,
		);
	});
});

describe("acceptInvitation", () => {
	it("creates the account with the normalized email, membership, teams and a session", async () => {
		const ctx = await createTestCtx({ mailer: null });
		const { admin, ws } = await setupAdmin(ctx);
		const team = await seedTeam(ctx, { workspaceId: ws.id });
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "New@Team.com",
			role: "member",
			teamIds: [team.id],
		});
		const res = await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, inv)), {
			name: "New",
			password: PW,
		});
		expect(res.user.email).toBe("new@team.com");
		expect(res.user).toMatchObject({
			kind: "person",
			locale: "en",
			theme: "system",
			isInstanceAdmin: false,
		});
		expect(res.workspace.id).toBe(ws.id);
		const sessionToken = expectDefined(res.sessionToken);
		expect((await resolveSession(ctx, sessionToken))?.user.id).toBe(
			res.user.id,
		);
		const [m] = await ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.userId, res.user.id));
		expect(m?.role).toBe("member");
		const tm = await ctx.db
			.select()
			.from(teamMembers)
			.where(eq(teamMembers.userId, res.user.id));
		expect(tm.map((t) => t.teamId)).toEqual([team.id]);
	});

	it("the spec example: Ana@Team.com becomes ana@team.com", async () => {
		const ctx = await createTestCtx();
		const admin = await seedUser(ctx);
		const ws = await seedWorkspace(ctx, { name: "W" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: admin.id,
			role: "admin",
		});
		const inv = await createInvitation(ctx, userActor(admin.id), ws.id, {
			email: "Ana@Team.com",
			role: "member",
			teamIds: [],
		});
		const res = await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, inv)), {
			name: "Ana",
			password: PW,
		});
		expect(res.user.email).toBe("ana@team.com");
	});

	it("requires name and password for a new account", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "n@y.co",
			role: "member",
			teamIds: [],
		});
		const t = tokenFrom(linkOf(ctx, inv));
		expect(
			(
				await expectError(
					acceptInvitation(ctx, null, t, { password: PW }),
					"validation",
				)
			)?.details?.field,
		).toBe("name");
		expect(
			(
				await expectError(
					acceptInvitation(ctx, null, t, { name: "N" }),
					"validation",
				)
			)?.details?.field,
		).toBe("password");
		expect(
			(
				await expectError(
					acceptInvitation(ctx, null, t, { name: "N", password: "short" }),
					"validation",
				)
			)?.details?.field,
		).toBe("password");
		// nothing consumed
		await acceptInvitation(ctx, null, t, { name: "N", password: PW });
	});

	it("an existing account without a session must log in", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		await seedUser(ctx, { email: "bob@y.co" });
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "bob@y.co",
			role: "member",
			teamIds: [],
		});
		const e = await expectError(
			acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, inv)), {
				name: "B",
				password: PW,
			}),
			"conflict",
		);
		expect(e?.details?.reason).toBe("login_required");
	});

	it("with a session: adds the membership, no sessionToken, marks it accepted", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const bob = await seedUser(ctx, { email: "bob@y.co" });
		const team = await seedTeam(ctx, { workspaceId: ws.id });
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "bob@y.co",
			role: "admin",
			teamIds: [team.id],
		});
		const res = await acceptInvitation(
			ctx,
			userActor(bob.id),
			tokenFrom(linkOf(ctx, inv)),
			{},
		);
		expect(res.sessionToken).toBeUndefined();
		expect(res.user.id).toBe(bob.id);
		const [m] = await ctx.db
			.select()
			.from(memberships)
			.where(
				and(eq(memberships.userId, bob.id), eq(memberships.workspaceId, ws.id)),
			);
		expect(m?.role).toBe("admin");
		expect(
			await ctx.db
				.select()
				.from(teamMembers)
				.where(eq(teamMembers.userId, bob.id)),
		).toHaveLength(1);
		const [row] = await ctx.db
			.select()
			.from(invitations)
			.where(eq(invitations.id, inv.invitation.id));
		expect(row?.acceptedBy).toBe(bob.id);
		expect(row?.acceptedAt).toBe(ctx.now());
		await expectError(
			acceptInvitation(ctx, userActor(bob.id), tokenFrom(linkOf(ctx, inv)), {}),
			"expired",
		);
	});

	it("accepting an email invitation with a session of that email marks it verified", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const bob = await seedUser(ctx, {
			email: "bob@y.co",
			emailVerifiedAt: null,
		});
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "bob@y.co",
			role: "member",
			teamIds: [],
		});
		const res = await acceptInvitation(
			ctx,
			userActor(bob.id),
			tokenFrom(linkOf(ctx, inv)),
			{},
		);
		expect(res.user.emailVerified).toBe(true);
		const [row] = await ctx.db.select().from(users).where(eq(users.id, bob.id));
		expect(row?.emailVerifiedAt).toBe(ctx.now());
	});

	it("a new account made through a token that was never mailed (the admin passed the link) is not verified", async () => {
		const ctx = await createTestCtx({ mailer: null });
		const { admin, ws } = await setupAdmin(ctx);
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "new@y.co",
			role: "member",
			teamIds: [],
		});
		expect(inv.emailed).toBe(false);
		const res = await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, inv)), {
			name: "New",
			password: PW,
		});
		expect(res.user.emailVerified).toBe(false);
	});

	it("a new account made through the mailed token has a verified email", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "new@y.co",
			role: "member",
			teamIds: [],
		});
		expect(inv.emailed).toBe(true);
		const res = await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, inv)), {
			name: "New",
			password: PW,
		});
		expect(res.user.emailVerified).toBe(true);
	});

	it("a mail that failed does not count as mailed: the account is not verified", async () => {
		const ctx = await createTestCtx({
			mailer: {
				send: async () => {
					throw new Error("smtp down");
				},
				ready: async () => true,
			},
		});
		const { admin, ws } = await setupAdmin(ctx);
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "new@y.co",
			role: "member",
			teamIds: [],
		});
		const [row] = await ctx.db.select().from(invitations);
		expect(row?.emailedAt).toBeNull();
		const res = await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, inv)), {
			name: "New",
			password: PW,
		});
		expect(res.user.emailVerified).toBe(false);
	});

	it("accepting with a session an email invitation that was never mailed does not verify", async () => {
		const ctx = await createTestCtx({ mailer: null });
		const { admin, ws } = await setupAdmin(ctx);
		const bob = await seedUser(ctx, {
			email: "bob@y.co",
			emailVerifiedAt: null,
		});
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "bob@y.co",
			role: "member",
			teamIds: [],
		});
		const res = await acceptInvitation(
			ctx,
			userActor(bob.id),
			tokenFrom(linkOf(ctx, inv)),
			{},
		);
		expect(res.user.emailVerified).toBe(false);
		const [row] = await ctx.db.select().from(users).where(eq(users.id, bob.id));
		expect(row?.emailVerifiedAt).toBeNull();
	});

	it("an open link never verifies the accepting person's email", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const bob = await seedUser(ctx, {
			email: "bob@y.co",
			emailVerifiedAt: null,
		});
		const inv = await createInvitation(ctx, admin, ws.id, {
			role: "member",
			teamIds: [],
		});
		const res = await acceptInvitation(
			ctx,
			userActor(bob.id),
			tokenFrom(linkOf(ctx, inv)),
			{},
		);
		expect(res.user.emailVerified).toBe(false);
	});

	it("a new account takes the locale of the screen, never the inviter's (es inviter, en screen and default)", async () => {
		const ctx = await createTestCtx({ mailer: null });
		const { admin, adminId, ws } = await setupAdmin(ctx);
		await ctx.db
			.update(users)
			.set({ locale: "es" })
			.where(eq(users.id, adminId));
		const open = await createInvitation(ctx, admin, ws.id, {
			role: "member",
			teamIds: [],
		});
		const en = await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, open)), {
			email: "a@y.co",
			name: "A",
			password: PW,
			locale: "en",
		});
		expect(en.user.locale).toBe("en");
		const none = await acceptInvitation(
			ctx,
			null,
			tokenFrom(linkOf(ctx, open)),
			{
				email: "b@y.co",
				name: "B",
				password: PW,
			},
		);
		expect(none.user.locale).toBe("en");
	});

	it("a session of another email is forbidden for an email invitation", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const eve = await seedUser(ctx, { email: "eve@y.co" });
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "bob@y.co",
			role: "member",
			teamIds: [],
		});
		const e = await expectError(
			acceptInvitation(ctx, userActor(eve.id), tokenFrom(linkOf(ctx, inv)), {}),
			"forbidden",
		);
		expect((e as unknown as OcicatError).text.es).toBe(
			"Esta invitación es para otro correo",
		);
		expect(
			await ctx.db
				.select()
				.from(memberships)
				.where(eq(memberships.userId, eve.id)),
		).toHaveLength(0);
		await previewInvitation(ctx, tokenFrom(linkOf(ctx, inv))); // still valid
	});

	it("an agent cannot accept an invitation", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const bot = await seedUser(ctx, { kind: "agent", email: null });
		const open = await createInvitation(ctx, admin, ws.id, {
			role: "member",
			teamIds: [],
		});
		// An agent has no session: answered like a missing one.
		await expectError(
			acceptInvitation(
				ctx,
				userActor(bot.id),
				tokenFrom(linkOf(ctx, open)),
				{},
			),
			"unauthenticated",
		);
	});

	it("already a member: role unchanged, succeeds", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const bob = await seedUser(ctx, { email: "bob@y.co" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: bob.id,
			role: "admin",
		});
		const open = await createInvitation(ctx, admin, ws.id, {
			role: "guest",
			teamIds: [],
		});
		const res = await acceptInvitation(
			ctx,
			userActor(bob.id),
			tokenFrom(linkOf(ctx, open)),
			{},
		);
		expect(res.workspace.id).toBe(ws.id);
		const [m] = await ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.userId, bob.id));
		expect(m?.role).toBe("admin");
	});

	it("open link accepted by two people: two memberships; needs an email", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const open = await createInvitation(ctx, admin, ws.id, {
			role: "member",
			teamIds: [],
		});
		const t = tokenFrom(linkOf(ctx, open));
		expect(
			(
				await expectError(
					acceptInvitation(ctx, null, t, { name: "P", password: PW }),
					"validation",
				)
			)?.details?.field,
		).toBe("email");
		const p = await acceptInvitation(ctx, null, t, {
			email: "P@y.co",
			name: "P",
			password: PW,
		});
		const q = await acceptInvitation(ctx, null, t, {
			email: "q@y.co",
			name: "Q",
			password: PW,
		});
		expect(p.user.email).toBe("p@y.co");
		const ms = await ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.workspaceId, ws.id));
		expect(ms).toHaveLength(3);
		expect(q.sessionToken).toBeTruthy();
		const e = await expectError(
			acceptInvitation(ctx, null, t, {
				email: "p@y.co",
				name: "P",
				password: PW,
			}),
			"conflict",
		);
		expect(e?.details?.reason).toBe("login_required");
	});

	it("open link with a session adds the actor whatever their email", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const eve = await seedUser(ctx, { email: "eve@y.co" });
		const open = await createInvitation(ctx, admin, ws.id, {
			role: "guest",
			teamIds: [],
		});
		await acceptInvitation(
			ctx,
			userActor(eve.id),
			tokenFrom(linkOf(ctx, open)),
			{},
		);
		const [m] = await ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.userId, eve.id));
		expect(m?.role).toBe("guest");
	});

	it("ignores deleted teams and skips teams for guests", async () => {
		const ctx = await createTestCtx();
		const { admin, adminId, ws } = await setupAdmin(ctx);
		const keep = await seedTeam(ctx, { workspaceId: ws.id });
		const gone = await seedTeam(ctx, { workspaceId: ws.id });
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "n@y.co",
			role: "member",
			teamIds: [keep.id, gone.id],
		});
		await deleteTeam(ctx, admin, gone.id);
		const res = await acceptInvitation(ctx, null, tokenFrom(linkOf(ctx, inv)), {
			name: "N",
			password: PW,
		});
		expect(
			(
				await ctx.db
					.select()
					.from(teamMembers)
					.where(eq(teamMembers.userId, res.user.id))
			).map((t) => t.teamId),
		).toEqual([keep.id]);

		// A guest seeded with team ids (e.g. role changed meanwhile) gets none.
		const team = await seedTeam(ctx, { workspaceId: ws.id });
		await seedInvitation(ctx, {
			workspaceId: ws.id,
			createdBy: adminId,
			role: "guest",
			teamIds: [team.id],
			email: "g@y.co",
			token: "g-token",
		});
		const g = await acceptInvitation(ctx, null, "g-token", {
			name: "G",
			password: PW,
		});
		expect(
			await ctx.db
				.select()
				.from(teamMembers)
				.where(eq(teamMembers.userId, g.user.id)),
		).toHaveLength(0);
	});

	it("two simultaneous accepts of the same email invitation: one user, one membership", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "race@y.co",
			role: "member",
			teamIds: [],
		});
		const t = tokenFrom(linkOf(ctx, inv));
		const results = await Promise.allSettled([
			acceptInvitation(ctx, null, t, { name: "R", password: PW }),
			acceptInvitation(ctx, null, t, { name: "R", password: PW }),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const loser = results.find((r) => r.status === "rejected");
		expect(["expired", "conflict"]).toContain(
			(loser as PromiseRejectedResult).reason.code,
		);
		expect(
			await ctx.db.select().from(users).where(eq(users.email, "race@y.co")),
		).toHaveLength(1);
		expect(
			await ctx.db
				.select()
				.from(memberships)
				.where(eq(memberships.workspaceId, ws.id)),
		).toHaveLength(2);
		expect(await ctx.db.select().from(sessions)).toHaveLength(2); // setup admin + new user
	});

	it("an account created after the invitation but before accepting is a conflict, not a duplicate", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const open = await createInvitation(ctx, admin, ws.id, {
			role: "member",
			teamIds: [],
		});
		const t = tokenFrom(linkOf(ctx, open));
		const results = await Promise.allSettled([
			acceptInvitation(ctx, null, t, {
				email: "same@y.co",
				name: "A",
				password: PW,
			}),
			acceptInvitation(ctx, null, t, {
				email: "same@y.co",
				name: "B",
				password: PW,
			}),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const loser = results.find(
			(r) => r.status === "rejected",
		) as PromiseRejectedResult;
		expect(loser.reason.code).toBe("conflict");
		expect(loser.reason.details.reason).toBe("login_required");
	});

	it("revoked between the cheap check and the write is expired", async () => {
		const ctx = await createTestCtx();
		const { admin, ws } = await setupAdmin(ctx);
		const inv = await createInvitation(ctx, admin, ws.id, {
			email: "n@y.co",
			role: "member",
			teamIds: [],
		});
		const slow = {
			hash: async (pw: string) => {
				await revokeInvitation(ctx, admin, inv.invitation.id);
				return `test-hash:${pw}`;
			},
			verify: ctx.hasher.verify,
		};
		await expectError(
			acceptInvitation(
				{ ...ctx, hasher: slow },
				null,
				tokenFrom(linkOf(ctx, inv)),
				{
					name: "N",
					password: PW,
				},
			),
			"expired",
		);
		expect(
			await ctx.db.select().from(users).where(eq(users.email, "n@y.co")),
		).toHaveLength(0);
	});
});
