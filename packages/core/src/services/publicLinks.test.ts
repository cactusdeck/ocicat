import {
	generateNKeysBetween,
	PUBLIC_COLUMN_MAX,
	type PublicBoardDTO,
} from "@cactusdeck/pulso-shared";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor, Ctx } from "../ctx";
import {
	memberships,
	projectMembers,
	projects,
	publicLinks,
	statuses,
	taskLabels,
	tasks,
	users,
} from "../db/schema";
import type { AdminEventHookArgs } from "../extensions";
import {
	expectDefined,
	seedLabel,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createProject, getProject, setProjectArchived } from "./projects";
import {
	createPublicLink,
	getPublicLink,
	readPublicBoard,
	revokePublicLink,
} from "./publicLinks";

/** The token at the end of a public link's URL. */
const tokenOf = (url: string | null): string => {
	const m = /\/public\/([^/]+)$/.exec(url ?? "");
	return expectDefined(m?.[1], "token in the url");
};

/** A world with a workspace admin who is not an installation admin. */
async function world() {
	const w = await setupTasks();
	const wsAdmin = await seedUser(w.ctx, { name: "Adela" });
	await seedMembership(w.ctx, {
		workspaceId: w.ws.id,
		userId: wsAdmin.id,
		role: "admin",
	});
	const guest = await seedUser(w.ctx, { name: "Gus" });
	await seedMembership(w.ctx, {
		workspaceId: w.ws.id,
		userId: guest.id,
		role: "guest",
	});
	await w.ctx.db
		.insert(projectMembers)
		.values({ projectId: w.project.id, userId: guest.id, createdAt: 0 });
	const admin = as(wsAdmin.id);
	const token = (scope: "read" | "write"): Actor => ({
		kind: "user",
		userId: w.ana.id,
		via: "api",
		token: {
			id: "tok-1",
			workspaceId: w.ws.id,
			scope,
			projectIds: null,
			clientName: null,
		},
	});
	return { ...w, wsAdmin, admin, guest, token };
}

/** The same `not_found` for every bad token: code, message and details. */
async function notFoundOf(ctx: Ctx, token: string) {
	const err = await rejection(readPublicBoard(ctx, token));
	return err && { code: err.code, message: err.message, details: err.details };
}

/** Inserts `n` tasks in one column, straight into the table (in chunks). */
async function bulkTasks(
	ctx: Ctx,
	projectId: string,
	statusId: string,
	n: number,
) {
	const ranks = generateNKeysBetween("a0", null, n);
	const rows = ranks.map((rank, i) => ({
		id: crypto.randomUUID(),
		projectId,
		number: 1000 + i,
		title: `T${i}`,
		searchText: `t${i}`,
		description: "secreto",
		statusId,
		priority: "none",
		rank,
		createdAt: 0,
		updatedAt: 0,
	}));
	for (let i = 0; i < rows.length; i += 500)
		await ctx.db.insert(tasks).values(rows.slice(i, i + 500));
	return rows;
}

/** Every key anywhere in the value, with its path. */
function keysOf(value: unknown, path = "$", out: string[] = []): string[] {
	if (Array.isArray(value))
		value.forEach((v, i) => {
			keysOf(v, `${path}[${i}]`, out);
		});
	else if (value && typeof value === "object")
		for (const [k, v] of Object.entries(value)) {
			out.push(`${path}.${k}`);
			keysOf(v, `${path}.${k}`, out);
		}
	return out;
}

const FORBIDDEN_KEY =
	/\.(id|[A-Za-z]*Id|userId|assignee[A-Za-z]*|description|email|workspace[A-Za-z]*)$/;

/**
 * A ctx whose `db` refuses transactions and records how many rows each
 * read returned: proves a read stays outside the write queue and bounded.
 */
function readOnlySpy(ctx: Ctx): { ctx: Ctx; rows: number[] } {
	const rows: number[] = [];
	const wrap = <T extends object>(obj: T): T =>
		new Proxy(obj, {
			get(target, p) {
				const v = Reflect.get(target, p, target);
				if (p === "transaction")
					return () => {
						throw new Error("readPublicBoard opened a transaction");
					};
				if (typeof v !== "function") return v;
				if (p === "then")
					return (ok?: (r: unknown) => unknown, ko?: (e: unknown) => unknown) =>
						v.call(
							target,
							(r: unknown) => {
								if (Array.isArray(r)) rows.push(r.length);
								return ok ? ok(r) : r;
							},
							ko,
						);
				return (...args: unknown[]) => {
					const out = v.apply(target, args);
					return out && typeof out === "object" ? wrap(out) : out;
				};
			},
		});
	return { ctx: { ...ctx, db: wrap(ctx.db) }, rows };
}

describe("public links: create, get, revoke", () => {
	it("create gives a URL under the public address (/public/) and keeps only the hash and the encrypted token", async () => {
		const w = await world();
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		expect(link.url?.startsWith(`${w.ctx.publicUrl}/public/`)).toBe(true);
		const token = tokenOf(link.url);
		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(link.createdAt).toBe(w.ctx.now());
		expect(link.createdBy).toEqual({ name: "Adela" });
		const rows = await w.ctx.db.select().from(publicLinks);
		expect(rows).toHaveLength(1);
		const row = expectDefined(rows[0]);
		expect(row.tokenHash).toBe(await w.ctx.sha256(token));
		expect(row.projectId).toBe(w.project.id);
		expect(row.revokedAt).toBeNull();
		expect(JSON.stringify(row)).not.toContain(token);
		expect(await w.ctx.secrets.decrypt(row.tokenEnc)).toBe(token);
	});

	it("get answers null without a link, then the same URL, decrypted", async () => {
		const w = await world();
		expect(await getPublicLink(w.ctx, w.admin, w.project.id)).toBeNull();
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		const got = await getPublicLink(w.ctx, as(w.ana.id), w.project.id);
		expect(got).toEqual(link);
	});

	it('a second create ("Cambiar enlace") leaves the old token dead and one live link', async () => {
		const w = await world();
		const first = await createPublicLink(w.ctx, w.admin, w.project.id);
		w.ctx.advance(1000);
		const second = await createPublicLink(w.ctx, w.admin, w.project.id);
		expect(tokenOf(second.url)).not.toBe(tokenOf(first.url));
		expect(await notFoundOf(w.ctx, tokenOf(first.url))).toMatchObject({
			code: "not_found",
		});
		await readPublicBoard(w.ctx, tokenOf(second.url));
		expect(await getPublicLink(w.ctx, w.admin, w.project.id)).toEqual(second);
		const live = (await w.ctx.db.select().from(publicLinks)).filter(
			(r) => r.revokedAt === null,
		);
		expect(live).toHaveLength(1);
	});

	it("revoke cuts the next read without a restart; revoking twice is quiet", async () => {
		const w = await world();
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		await readPublicBoard(w.ctx, tokenOf(link.url));
		await revokePublicLink(w.ctx, w.admin, w.project.id);
		expect(await notFoundOf(w.ctx, tokenOf(link.url))).toMatchObject({
			code: "not_found",
		});
		expect(await getPublicLink(w.ctx, w.admin, w.project.id)).toBeNull();
		await revokePublicLink(w.ctx, w.admin, w.project.id);
	});

	it("revoked, archived, deleted and invented tokens all give the same not_found; unarchiving brings the link back", async () => {
		const w = await world();
		const revoked = tokenOf(
			(await createPublicLink(w.ctx, w.admin, w.project.id)).url,
		);
		const live = tokenOf(
			(await createPublicLink(w.ctx, w.admin, w.project.id)).url,
		);
		const other = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "DEL",
		});
		const deleted = tokenOf(
			(await createPublicLink(w.ctx, w.admin, other.project.id)).url,
		);
		await w.ctx.db.delete(projects).where(eq(projects.id, other.project.id));
		const invented = w.ctx.randomToken();
		const baseline = await notFoundOf(w.ctx, invented);
		expect(baseline).toMatchObject({ code: "not_found" });
		expect(await notFoundOf(w.ctx, revoked)).toEqual(baseline);
		expect(await notFoundOf(w.ctx, deleted)).toEqual(baseline);
		for (const odd of ["", "x", "a/b", "%00", `${invented}x`, "Ω".repeat(43)])
			expect(await notFoundOf(w.ctx, odd)).toEqual(baseline);
		await setProjectArchived(w.ctx, w.admin, w.project.id, true);
		expect(await notFoundOf(w.ctx, live)).toEqual(baseline);
		await setProjectArchived(w.ctx, w.admin, w.project.id, false);
		const board = await readPublicBoard(w.ctx, live);
		expect(board.project.key).toBe("PUL");
		// The deleted project's rows went with it.
		expect(
			await w.ctx.db
				.select()
				.from(publicLinks)
				.where(eq(publicLinks.projectId, other.project.id)),
		).toEqual([]);
	});

	it("on an archived project: get and revoke work, create is a conflict", async () => {
		const w = await world();
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		await setProjectArchived(w.ctx, w.admin, w.project.id, true);
		expect(await getPublicLink(w.ctx, w.admin, w.project.id)).toEqual(link);
		const err = await rejection(createPublicLink(w.ctx, w.admin, w.project.id));
		expect(err?.code).toBe("conflict");
		await revokePublicLink(w.ctx, w.admin, w.project.id);
		expect(await getPublicLink(w.ctx, w.admin, w.project.id)).toBeNull();
	});

	it("members and guests who read the project get forbidden; outsiders not_found; tokens are refused", async () => {
		const w = await world();
		await createPublicLink(w.ctx, w.admin, w.project.id);
		const outsider = await seedUser(w.ctx);
		const restricted = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		for (const run of [getPublicLink, createPublicLink, revokePublicLink]) {
			expect(
				(await rejection(run(w.ctx, as(w.bob.id), w.project.id)))?.code,
			).toBe("forbidden");
			expect(
				(await rejection(run(w.ctx, as(w.guest.id), w.project.id)))?.code,
			).toBe("forbidden");
			expect(
				(await rejection(run(w.ctx, as(outsider.id), w.project.id)))?.code,
			).toBe("not_found");
			expect(
				(await rejection(run(w.ctx, as(w.bob.id), restricted.project.id)))
					?.code,
			).toBe("not_found");
			expect(
				(await rejection(run(w.ctx, as(w.bob.id), "no-such-project")))?.code,
			).toBe("not_found");
			// A token, even an admin's that reads the project: refused, never not found.
			for (const scope of ["read", "write"] as const)
				expect(
					(await rejection(run(w.ctx, w.token(scope), w.project.id)))?.code,
				).toBe("forbidden");
		}
		// Nothing changed: the admin's link is still the only one, still live.
		const rows = await w.ctx.db.select().from(publicLinks);
		expect(rows.filter((r) => r.revokedAt === null)).toHaveLength(1);
	});

	it("a policy that grants project.share to a member lets them create it", async () => {
		const w = await world();
		const ctx: Ctx = {
			...w.ctx,
			policies: [
				async ({ action }, next) =>
					action === "project.share" ? true : next(),
			],
		};
		const link = await createPublicLink(ctx, as(w.bob.id), w.project.id);
		expect(link.createdBy).toEqual({ name: "Bob" });
	});

	it("a policy that grants project.share to everyone still gives it to no token", async () => {
		const w = await world();
		const asked: string[] = [];
		const ctx: Ctx = {
			...w.ctx,
			policies: [
				async ({ action }, next) => {
					asked.push(action);
					return action === "project.share" ? true : next();
				},
			],
		};
		const link = await createPublicLink(ctx, w.admin, w.project.id);
		for (const run of [getPublicLink, createPublicLink, revokePublicLink])
			for (const scope of ["read", "write"] as const)
				expect(
					(await rejection(run(ctx, w.token(scope), w.project.id)))?.code,
				).toBe("forbidden");
		// The token's limits come before any policy: none was asked about a token.
		expect(asked.filter((a) => a === "project.share")).toHaveLength(1);
		expect(await getPublicLink(ctx, w.admin, w.project.id)).toEqual(link);
	});

	it("the link outlives its creator's role and account; createdBy is then null", async () => {
		const w = await world();
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		await w.ctx.db
			.delete(memberships)
			.where(eq(memberships.userId, w.wsAdmin.id));
		await readPublicBoard(w.ctx, tokenOf(link.url));
		expect(
			(await getPublicLink(w.ctx, as(w.ana.id), w.project.id))?.createdBy,
		).toEqual({ name: "Adela" });
		await w.ctx.db.delete(users).where(eq(users.id, w.wsAdmin.id));
		await readPublicBoard(w.ctx, tokenOf(link.url));
		const got = await getPublicLink(w.ctx, as(w.ana.id), w.project.id);
		expect(got?.createdBy).toBeNull();
		expect(got?.url).toBe(link.url);
	});

	it("a token the secret.key cannot read: url null, still live, the warning never carries it", async () => {
		const w = await world();
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		const token = tokenOf(link.url);
		const ctx: Ctx = {
			...w.ctx,
			secrets: {
				...w.ctx.secrets,
				decrypt: async () => {
					throw new Error("Unreadable secret");
				},
			},
		};
		const got = await getPublicLink(ctx, w.admin, w.project.id);
		expect(got).toEqual({ ...link, url: null });
		await readPublicBoard(ctx, token);
		expect(w.ctx.warnings.length).toBeGreaterThan(0);
		for (const line of w.ctx.warnings) expect(line).not.toContain(token);
	});

	it("emits project.shared on create and on revoke, never with the token", async () => {
		const w = await world();
		const seen: AdminEventHookArgs[] = [];
		w.ctx.hooks.adminEvents = [async (a) => void seen.push(a)];
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		await revokePublicLink(w.ctx, w.admin, w.project.id);
		// Nothing to revoke: no event.
		await revokePublicLink(w.ctx, w.admin, w.project.id);
		expect(seen.map((s) => s.event)).toEqual([
			{
				kind: "project.shared",
				workspaceId: w.ws.id,
				projectId: w.project.id,
				targetId: w.project.id,
				data: { change: "created" },
			},
			{
				kind: "project.shared",
				workspaceId: w.ws.id,
				projectId: w.project.id,
				targetId: w.project.id,
				data: { change: "revoked" },
			},
		]);
		const text = JSON.stringify(seen.map((s) => s.event));
		expect(text).not.toContain(tokenOf(link.url));
		expect(text).not.toContain("/public/");
	});
});

describe("readPublicBoard: what anyone with the link sees", () => {
	it("columns in order with their cards by rank, and nothing about people or internals", async () => {
		const w = await world();
		const todo = w.status("Por hacer");
		const label = await seedLabel(w.ctx, {
			workspaceId: w.ws.id,
			name: "Frontend",
			color: "red",
		});
		const beta = await seedLabel(w.ctx, {
			workspaceId: w.ws.id,
			name: "Beta",
			color: "blue",
		});
		const parent = await seedTask(w.ctx, {
			projectId: w.project.id,
			statusId: todo.id,
			title: "Portada",
			description: "notas internas",
			priority: "high",
			type: "story",
			dueDate: "2026-12-01",
			primaryAssigneeId: w.bob.id,
		});
		await w.ctx.db.insert(taskLabels).values([
			{ taskId: parent.id, labelId: label.id },
			{ taskId: parent.id, labelId: beta.id },
		]);
		const done = w.status("Hecho");
		await seedTask(w.ctx, {
			projectId: w.project.id,
			statusId: done.id,
			title: "Sub hecha",
			parentId: parent.id,
		});
		await seedTask(w.ctx, {
			projectId: w.project.id,
			statusId: todo.id,
			title: "Sub abierta",
			parentId: parent.id,
		});
		await seedTask(w.ctx, {
			projectId: w.project.id,
			statusId: todo.id,
			title: "Borrada",
			deletedAt: 1,
		});
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		const board: PublicBoardDTO = await readPublicBoard(
			w.ctx,
			tokenOf(link.url),
		);
		expect(board.project).toEqual({
			name: w.project.name,
			key: "PUL",
			color: w.project.color,
			icon: w.project.icon,
		});
		expect(board.generatedAt).toBe(w.ctx.now());
		const order = await w.ctx.db
			.select({ name: statuses.name })
			.from(statuses)
			.where(eq(statuses.projectId, w.project.id))
			.orderBy(asc(statuses.position));
		expect(order).toHaveLength(5);
		expect(board.columns.map((c) => c.name)).toEqual(order.map((s) => s.name));
		const first = expectDefined(
			board.columns.find((c) => c.name === todo.name),
		);
		expect(first.category).toBe(todo.category);
		expect(first.color).toBe(todo.color);
		expect(first.total).toBe(2);
		expect(first.cards.map((c) => c.title)).toEqual(["Portada", "Sub abierta"]);
		expect(first.cards[0]).toEqual({
			ref: "PUL-1",
			title: "Portada",
			type: "story",
			priority: "high",
			dueDate: "2026-12-01",
			labels: [
				{ name: "Beta", color: "blue" },
				{ name: "Frontend", color: "red" },
			],
			subtasks: { total: 2, done: 1 },
		});
		const doneColumn = expectDefined(
			board.columns.find((c) => c.name === done.name),
		);
		expect(doneColumn.cards.map((c) => c.title)).toEqual(["Sub hecha"]);
		const keys = keysOf(board);
		expect(keys.filter((k) => FORBIDDEN_KEY.test(k))).toEqual([]);
		const text = JSON.stringify(board);
		for (const secret of [
			"notas internas",
			"Borrada",
			w.bob.id,
			w.project.id,
			w.ws.id,
			parent.id,
			todo.id,
			label.id,
			"Bob",
		])
			expect(text).not.toContain(secret);
	});

	it(`a column of 205 cards brings ${PUBLIC_COLUMN_MAX} and total 205`, async () => {
		const w = await world();
		const todo = w.status("Por hacer");
		const rows = await bulkTasks(w.ctx, w.project.id, todo.id, 205);
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		const board = await readPublicBoard(w.ctx, tokenOf(link.url));
		const column = expectDefined(
			board.columns.find((c) => c.name === todo.name),
		);
		expect(column.total).toBe(205);
		expect(column.cards).toHaveLength(PUBLIC_COLUMN_MAX);
		expect(column.cards.map((c) => c.title)).toEqual(
			rows.slice(0, PUBLIC_COLUMN_MAX).map((r) => r.title),
		);
	});

	it("5,000 cards in a column: 200 and the total, without a transaction and without reading them all", async () => {
		const w = await world();
		const todo = w.status("Por hacer");
		await bulkTasks(w.ctx, w.project.id, todo.id, 5000);
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		const spy = readOnlySpy(w.ctx);
		const board = await readPublicBoard(spy.ctx, tokenOf(link.url));
		const column = expectDefined(
			board.columns.find((c) => c.name === todo.name),
		);
		expect(column.total).toBe(5000);
		expect(column.cards).toHaveLength(PUBLIC_COLUMN_MAX);
		expect(spy.rows.length).toBeGreaterThan(0);
		expect(Math.max(...spy.rows)).toBeLessThanOrEqual(PUBLIC_COLUMN_MAX);
	}, 60_000);

	it("admit runs only for a live link, before the board is read; when it throws, nothing is read", async () => {
		const w = await world();
		const link = await createPublicLink(w.ctx, w.admin, w.project.id);
		let admitted = 0;
		await readPublicBoard(w.ctx, w.ctx.randomToken(), {
			admit: () => {
				admitted++;
			},
		}).catch(() => {});
		expect(admitted).toBe(0);
		const spy = readOnlySpy(w.ctx);
		const err = await rejection(
			readPublicBoard(spy.ctx, tokenOf(link.url), {
				admit: () => {
					throw new Error("too many");
				},
			}),
		);
		expect(err?.message).toBe("too many");
		// Only the lookup of the link ran.
		expect(spy.rows).toEqual([1]);
	});
});

describe("ProjectDetailDTO.canShare: whether the viewer may share", () => {
	it("admins yes; members, guests and tokens no; a policy can grant it", async () => {
		const w = await world();
		const detail = (ctx: Ctx, a: Actor) =>
			getProject(ctx, a, w.ws.id, w.project.id).then((d) => d.canShare);
		expect(await detail(w.ctx, w.admin)).toBe(true);
		expect(await detail(w.ctx, as(w.ana.id))).toBe(true);
		expect(await detail(w.ctx, as(w.bob.id))).toBe(false);
		expect(await detail(w.ctx, as(w.guest.id))).toBe(false);
		expect(await detail(w.ctx, w.token("write"))).toBe(false);
		expect(await detail(w.ctx, w.token("read"))).toBe(false);
		const granting: Ctx = {
			...w.ctx,
			policies: [
				async ({ action }, next) =>
					action === "project.share" ? true : next(),
			],
		};
		expect(await detail(granting, as(w.bob.id))).toBe(true);
	});

	it("a new project tells its creator", async () => {
		const w = await world();
		const created = await createProject(w.ctx, w.admin, w.ws.id, {
			name: "Nuevo",
		});
		expect(created.canShare).toBe(true);
		const byMember = await createProject(w.ctx, as(w.bob.id), w.ws.id, {
			name: "Otro",
		});
		expect(byMember.canShare).toBe(false);
	});
});
