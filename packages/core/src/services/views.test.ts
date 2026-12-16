import {
	type CreateViewInput,
	MAX_VIEWS_PER_SCOPE,
	type Text,
	type ViewConfig,
} from "@ocicat/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { memberships, projectMembers, projects, views } from "../db/schema";
import {
	makeView,
	seedMembership,
	seedProject,
	seedSetup,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { removeMember } from "./members";
import { createView, deleteView, listViews, updateView } from "./views";

const as = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

const CONFIG: ViewConfig = {
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
	groupBy: "status",
};

const failure = (p: Promise<unknown>) =>
	p.then(
		() => null,
		(e: { code?: string; message?: string; text?: Text }) => e,
	);
const code = async (p: Promise<unknown>) => {
	const e = await failure(p);
	return e === null ? "ok" : (e.code ?? `crash: ${e.message}`);
};

async function setup() {
	const ctx = await createTestCtx();
	const { user: ana, workspace } = await seedSetup(ctx);
	const ws = workspace.id;
	const { project } = await seedProject(ctx, { workspaceId: ws, key: "PUL" });
	const person = async (role: "member" | "guest") => {
		const u = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: ws, userId: u.id, role });
		return u;
	};
	const owner = await person("member");
	const other = await person("member");
	const guest = await person("guest");
	await ctx.db
		.insert(projectMembers)
		.values({ projectId: project.id, userId: guest.id, createdAt: 1 });
	const outsider = await seedUser(ctx);
	const input = (over: Partial<CreateViewInput> = {}): CreateViewInput => ({
		workspaceId: ws,
		projectId: project.id,
		name: "Mine",
		shared: false,
		config: CONFIG,
		...over,
	});
	return {
		ctx,
		ana,
		ws,
		project,
		owner,
		other,
		guest,
		outsider,
		person,
		input,
	};
}
type Env = Awaited<ReturnType<typeof setup>>;

const WHO = ["owner", "other", "admin", "guest", "outsider"] as const;
type Who = (typeof WHO)[number];
const actorOf = (e: Env, who: Who) =>
	as(
		{
			owner: e.owner,
			other: e.other,
			admin: e.ana,
			guest: e.guest,
			outsider: e.outsider,
		}[who].id,
	);

type Outcome = "ok" | "absent" | "not_found" | "forbidden";
type Row = [Who, "personal" | "shared", "read" | "edit" | "delete", Outcome];

/** Who can do what with a project view (rows are written out: the table is the spec). */
const PROJECT_TABLE: Row[] = [
	["owner", "personal", "read", "ok"],
	["owner", "personal", "edit", "ok"],
	["owner", "personal", "delete", "ok"],
	["other", "personal", "read", "absent"],
	["other", "personal", "edit", "not_found"],
	["other", "personal", "delete", "not_found"],
	["admin", "personal", "read", "absent"],
	["admin", "personal", "edit", "not_found"],
	["admin", "personal", "delete", "not_found"],
	["guest", "personal", "read", "absent"],
	["guest", "personal", "edit", "not_found"],
	["guest", "personal", "delete", "not_found"],
	["outsider", "personal", "read", "not_found"],
	["outsider", "personal", "edit", "not_found"],
	["outsider", "personal", "delete", "not_found"],
	["owner", "shared", "read", "ok"],
	["owner", "shared", "edit", "ok"],
	["owner", "shared", "delete", "ok"],
	["other", "shared", "read", "ok"],
	["other", "shared", "edit", "ok"],
	["other", "shared", "delete", "ok"],
	["admin", "shared", "read", "ok"],
	["admin", "shared", "edit", "ok"],
	["admin", "shared", "delete", "ok"],
	["guest", "shared", "read", "ok"],
	["guest", "shared", "edit", "forbidden"],
	["guest", "shared", "delete", "forbidden"],
	["outsider", "shared", "read", "not_found"],
	["outsider", "shared", "edit", "not_found"],
	["outsider", "shared", "delete", "not_found"],
];

describe("permission table: project views", () => {
	it.each(PROJECT_TABLE)(
		"%s / %s view / %s -> %s",
		async (who, kind, op, expected) => {
			const e = await setup();
			const row = await makeView(e.ctx, {
				workspaceId: e.ws,
				projectId: e.project.id,
				ownerId: e.owner.id,
				shared: kind === "shared",
				name: "Target",
			});
			const actor = actorOf(e, who);
			if (op === "read") {
				const scope = { workspaceId: e.ws, projectId: e.project.id };
				if (expected === "not_found")
					return expect(await code(listViews(e.ctx, actor, scope))).toBe(
						"not_found",
					);
				const ids = (await listViews(e.ctx, actor, scope)).map((v) => v.id);
				return expect(ids.includes(row.id)).toBe(expected === "ok");
			}
			const run =
				op === "edit"
					? updateView(e.ctx, actor, row.id, { name: "Renamed" })
					: deleteView(e.ctx, actor, row.id);
			expect(await code(run)).toBe(expected);
			const [after] = await e.ctx.db
				.select()
				.from(views)
				.where(eq(views.id, row.id));
			if (expected !== "ok") expect(after?.name).toBe("Target");
			else if (op === "edit") expect(after?.name).toBe("Renamed");
			else expect(after).toBeUndefined();
		},
	);
});

const WORKSPACE_TABLE: Row[] = [
	["owner", "personal", "read", "ok"],
	["owner", "personal", "edit", "ok"],
	["owner", "personal", "delete", "ok"],
	["other", "personal", "read", "absent"],
	["other", "personal", "edit", "not_found"],
	["admin", "personal", "read", "absent"],
	["admin", "personal", "delete", "not_found"],
	["guest", "personal", "edit", "not_found"],
	["outsider", "personal", "read", "not_found"],
	["outsider", "personal", "edit", "not_found"],
	["owner", "shared", "edit", "ok"],
	["owner", "shared", "delete", "ok"],
	["other", "shared", "read", "ok"],
	["other", "shared", "edit", "forbidden"],
	["other", "shared", "delete", "forbidden"],
	["admin", "shared", "read", "ok"],
	["admin", "shared", "edit", "ok"],
	["admin", "shared", "delete", "ok"],
	["guest", "shared", "read", "ok"],
	["guest", "shared", "edit", "forbidden"],
	["guest", "shared", "delete", "forbidden"],
	["outsider", "shared", "read", "not_found"],
	["outsider", "shared", "edit", "not_found"],
	["outsider", "shared", "delete", "not_found"],
];

describe("permission table: workspace views", () => {
	it.each(WORKSPACE_TABLE)(
		"%s / %s view / %s -> %s",
		async (who, kind, op, expected) => {
			const e = await setup();
			const row = await makeView(e.ctx, {
				workspaceId: e.ws,
				projectId: null,
				ownerId: e.owner.id,
				shared: kind === "shared",
				name: "Target",
			});
			const actor = actorOf(e, who);
			if (op === "read") {
				const scope = { workspaceId: e.ws, projectId: null };
				if (expected === "not_found")
					return expect(await code(listViews(e.ctx, actor, scope))).toBe(
						"not_found",
					);
				const ids = (await listViews(e.ctx, actor, scope)).map((v) => v.id);
				return expect(ids.includes(row.id)).toBe(expected === "ok");
			}
			const run =
				op === "edit"
					? updateView(e.ctx, actor, row.id, { name: "Renamed" })
					: deleteView(e.ctx, actor, row.id);
			expect(await code(run)).toBe(expected);
		},
	);
});

describe("permission table: creating a shared view", () => {
	const CREATE: [Who, "project" | "workspace", Outcome][] = [
		["owner", "project", "ok"],
		["other", "project", "ok"],
		["admin", "project", "ok"],
		["guest", "project", "forbidden"],
		["outsider", "project", "not_found"],
		["owner", "workspace", "ok"],
		["admin", "workspace", "ok"],
		["guest", "workspace", "forbidden"],
		["outsider", "workspace", "not_found"],
	];
	it.each(CREATE)("%s shares a %s view -> %s", async (who, level, expected) => {
		const e = await setup();
		const projectId = level === "project" ? e.project.id : null;
		const actor = actorOf(e, who);
		expect(
			await code(
				createView(e.ctx, actor, e.input({ projectId, shared: true })),
			),
		).toBe(expected);
		expect((await e.ctx.db.select().from(views)).length).toBe(
			expected === "ok" ? 1 : 0,
		);
	});

	it("a guest with access creates a personal view but cannot share it afterwards", async () => {
		const e = await setup();
		const g = as(e.guest.id);
		const v = await createView(e.ctx, g, e.input());
		expect(v).toMatchObject({ shared: false, ownerId: e.guest.id, mine: true });
		expect(await code(updateView(e.ctx, g, v.id, { shared: true }))).toBe(
			"forbidden",
		);
		const w = await createView(e.ctx, g, e.input({ projectId: null }));
		expect(w.shared).toBe(false);
		expect(await code(updateView(e.ctx, g, w.id, { shared: true }))).toBe(
			"forbidden",
		);
	});

	it("sharing and un-sharing through update", async () => {
		const e = await setup();
		const o = as(e.owner.id);
		const v = await createView(e.ctx, o, e.input());
		expect(await updateView(e.ctx, o, v.id, { shared: true })).toMatchObject({
			shared: true,
			ownerId: e.owner.id,
		});
		expect(await updateView(e.ctx, o, v.id, { shared: false })).toMatchObject({
			shared: false,
		});
	});
});

describe("un-sharing", () => {
	it("only the owner may turn a shared view personal", async () => {
		const e = await setup();
		const row = await makeView(e.ctx, {
			workspaceId: e.ws,
			projectId: e.project.id,
			ownerId: e.owner.id,
			shared: true,
		});
		expect(
			await code(updateView(e.ctx, as(e.ana.id), row.id, { shared: false })),
		).toBe("forbidden");
		expect(
			await code(updateView(e.ctx, as(e.other.id), row.id, { shared: false })),
		).toBe("forbidden");
		// ... but they may still rename it.
		expect(
			await code(updateView(e.ctx, as(e.other.id), row.id, { name: "x" })),
		).toBe("ok");
		expect(
			await code(updateView(e.ctx, as(e.owner.id), row.id, { shared: false })),
		).toBe("ok");
	});

	it("a shared view with no owner cannot be un-shared", async () => {
		const e = await setup();
		const row = await makeView(e.ctx, {
			workspaceId: e.ws,
			projectId: e.project.id,
			ownerId: null,
			shared: true,
		});
		expect(
			await code(updateView(e.ctx, as(e.ana.id), row.id, { shared: false })),
		).toBe("forbidden");
		const [after] = await e.ctx.db.select().from(views);
		expect(after?.shared).toBe(true);
	});
});

describe("an extension's layout", () => {
	it("createView, updateView and listViews keep `ext:<id>.<name>` as it is; the other views do not change", async () => {
		const e = await setup();
		const actor = as(e.owner.id);
		const board = await createView(
			e.ctx,
			actor,
			e.input({ name: "Board", config: { ...CONFIG, layout: "board" } }),
		);
		const ext = await createView(
			e.ctx,
			actor,
			e.input({
				name: "Table",
				config: { ...CONFIG, layout: "ext:sample.table" },
			}),
		);
		expect(ext.config.layout).toBe("ext:sample.table");
		expect(ext.broken).toBe(false);
		const moved = await updateView(e.ctx, actor, board.id, {
			config: { ...CONFIG, layout: "ext:sample.cards" },
		});
		expect(moved.config.layout).toBe("ext:sample.cards");
		const back = await updateView(e.ctx, actor, moved.id, {
			config: { ...CONFIG, layout: "board" },
		});
		expect(back.config.layout).toBe("board");
		const list = await listViews(e.ctx, actor, {
			workspaceId: e.ws,
			projectId: e.project.id,
		});
		expect(list.map((v) => [v.name, v.config.layout, v.broken]).sort()).toEqual(
			[
				["Board", "board", false],
				["Table", "ext:sample.table", false],
			],
		);
		expect(
			await code(
				createView(
					e.ctx,
					actor,
					e.input({
						name: "Bad",
						config: {
							...CONFIG,
							layout: "ext:Sample" as ViewConfig["layout"],
						},
					}),
				),
			),
		).toBe("validation");
	});
});

describe("listViews", () => {
	it("returns mine plus the shared ones of that scope, shared first, then by name", async () => {
		const e = await setup();
		const base = { workspaceId: e.ws, projectId: e.project.id };
		await makeView(e.ctx, { ...base, ownerId: e.owner.id, name: "b mine" });
		await makeView(e.ctx, { ...base, ownerId: e.owner.id, name: "A mine" });
		await makeView(e.ctx, {
			...base,
			ownerId: e.other.id,
			shared: true,
			name: "z shared",
		});
		await makeView(e.ctx, {
			...base,
			ownerId: e.other.id,
			shared: true,
			name: "Y shared",
		});
		await makeView(e.ctx, { ...base, ownerId: e.other.id, name: "theirs" });
		await makeView(e.ctx, {
			workspaceId: e.ws,
			projectId: null,
			ownerId: e.owner.id,
			shared: true,
			name: "ws level",
		});
		const list = await listViews(e.ctx, as(e.owner.id), {
			workspaceId: e.ws,
			projectId: e.project.id,
		});
		expect(list.map((v) => v.name)).toEqual([
			"Y shared",
			"z shared",
			"A mine",
			"b mine",
		]);
		expect(list.map((v) => v.mine)).toEqual([false, false, true, true]);
		expect(list.every((v) => !v.broken)).toBe(true);
	});

	it("accepts the workspace slug as well as its id", async () => {
		const e = await setup();
		await makeView(e.ctx, {
			workspaceId: e.ws,
			projectId: null,
			ownerId: e.owner.id,
			shared: true,
		});
		const [w] = await e.ctx.db.query.workspaces.findMany();
		const slug = w?.slug ?? "";
		const bySlug = await listViews(e.ctx, as(e.owner.id), {
			workspaceId: slug,
			projectId: null,
		});
		expect(bySlug).toHaveLength(1);
		const created = await createView(
			e.ctx,
			as(e.owner.id),
			e.input({ workspaceId: slug, projectId: null }),
		);
		expect(created.workspaceId).toBe(e.ws);
	});

	it("a projectId of another workspace is not_found, also for someone who can see it there", async () => {
		const e = await setup();
		const ws2 = await seedWorkspace(e.ctx);
		await seedMembership(e.ctx, { workspaceId: ws2.id, userId: e.owner.id });
		const { project: p2 } = await seedProject(e.ctx, {
			workspaceId: ws2.id,
			key: "OTH",
		});
		const o = as(e.owner.id);
		expect(
			await code(listViews(e.ctx, o, { workspaceId: e.ws, projectId: p2.id })),
		).toBe("not_found");
		expect(
			await code(createView(e.ctx, o, e.input({ projectId: p2.id }))),
		).toBe("not_found");
	});

	it("never returns a personal view whose owner is null, and nobody can open, edit or delete it", async () => {
		const e = await setup();
		const row = await makeView(e.ctx, {
			workspaceId: e.ws,
			projectId: e.project.id,
			ownerId: null,
			shared: false,
		});
		const scope = { workspaceId: e.ws, projectId: e.project.id };
		for (const who of ["owner", "other", "admin"] as const) {
			const a = actorOf(e, who);
			expect(await listViews(e.ctx, a, scope)).toEqual([]);
			expect(await code(updateView(e.ctx, a, row.id, { name: "x" }))).toBe(
				"not_found",
			);
			expect(await code(deleteView(e.ctx, a, row.id))).toBe("not_found");
		}
		expect(await e.ctx.db.select().from(views)).toHaveLength(1);
	});

	it("a system actor sees the shared views only", async () => {
		const e = await setup();
		const base = { workspaceId: e.ws, projectId: e.project.id };
		await makeView(e.ctx, { ...base, ownerId: e.owner.id, name: "p" });
		await makeView(e.ctx, {
			...base,
			ownerId: e.owner.id,
			shared: true,
			name: "s",
		});
		const list = await listViews(e.ctx, { kind: "system" }, base);
		expect(list.map((v) => v.name)).toEqual(["s"]);
		expect(list[0]?.mine).toBe(false);
	});
});

describe("an owner who can no longer share in the scope", () => {
	it("no longer edits their shared views, but may still take them back", async () => {
		const e = await setup();
		const o = as(e.owner.id);
		const inProject = await createView(e.ctx, o, e.input({ shared: true }));
		const inWorkspace = await createView(
			e.ctx,
			o,
			e.input({ projectId: null, shared: true }),
		);
		// Made a guest who still sees the project: sharing is never a guest's.
		await e.ctx.db
			.update(memberships)
			.set({ role: "guest" })
			.where(
				and(
					eq(memberships.workspaceId, e.ws),
					eq(memberships.userId, e.owner.id),
				),
			);
		await e.ctx.db
			.insert(projectMembers)
			.values({ projectId: e.project.id, userId: e.owner.id, createdAt: 1 });
		for (const v of [inProject, inWorkspace]) {
			expect(await code(updateView(e.ctx, o, v.id, { name: "x" }))).toBe(
				"forbidden",
			);
			expect(
				await code(
					updateView(e.ctx, o, v.id, {
						config: { ...CONFIG, groupBy: "priority" },
					}),
				),
			).toBe("forbidden");
		}
		const listed = await listViews(e.ctx, o, {
			workspaceId: e.ws,
			projectId: e.project.id,
		});
		expect(listed.map((v) => [v.mine, v.canEdit])).toEqual([[true, false]]);
		const [stored] = await e.ctx.db
			.select()
			.from(views)
			.where(eq(views.id, inProject.id));
		expect(stored?.name).toBe("Mine");
		// Un-sharing takes it out of everyone else's list; then it is theirs to edit.
		expect(
			await code(updateView(e.ctx, o, inProject.id, { shared: false })),
		).toBe("ok");
		expect(
			await code(updateView(e.ctx, o, inProject.id, { name: "Just mine" })),
		).toBe("ok");
		// Whoever manages the scope still edits it.
		expect(
			await code(
				updateView(e.ctx, as(e.ana.id), inWorkspace.id, { name: "Team" }),
			),
		).toBe("ok");
	});
});

describe("someone who lost access to the project", () => {
	it("gets not_found for their own views too", async () => {
		const e = await setup();
		const row = await makeView(e.ctx, {
			workspaceId: e.ws,
			projectId: e.project.id,
			ownerId: e.owner.id,
		});
		await e.ctx.db
			.update(projects)
			.set({ visibility: "restricted" })
			.where(eq(projects.id, e.project.id));
		const o = as(e.owner.id);
		expect(
			await code(
				listViews(e.ctx, o, { workspaceId: e.ws, projectId: e.project.id }),
			),
		).toBe("not_found");
		expect(await code(updateView(e.ctx, o, row.id, { name: "x" }))).toBe(
			"not_found",
		);
		expect(await code(deleteView(e.ctx, o, row.id))).toBe("not_found");
		expect(await code(createView(e.ctx, o, e.input()))).toBe("not_found");
	});
});

describe("canEdit and mine", () => {
	it("are computed for who is looking", async () => {
		const e = await setup();
		const base = { workspaceId: e.ws, projectId: e.project.id };
		const s = await makeView(e.ctx, {
			...base,
			ownerId: e.owner.id,
			shared: true,
		});
		const flags = async (who: Who) => {
			const [v] = await listViews(e.ctx, actorOf(e, who), base);
			return [v?.mine, v?.canEdit];
		};
		expect(await flags("owner")).toEqual([true, true]);
		expect(await flags("other")).toEqual([false, true]);
		expect(await flags("admin")).toEqual([false, true]);
		expect(await flags("guest")).toEqual([false, false]);
		expect(s.shared).toBe(true);
	});
});

describe("members who leave", () => {
	it("drops their personal views, keeps the shared ones with no owner and canEdit by role", async () => {
		const e = await setup();
		const pbase = {
			workspaceId: e.ws,
			projectId: e.project.id,
			ownerId: e.owner.id,
		};
		const wbase = { workspaceId: e.ws, projectId: null, ownerId: e.owner.id };
		const pPers = await makeView(e.ctx, { ...pbase, name: "pp" });
		const wPers = await makeView(e.ctx, { ...wbase, name: "wp" });
		const pShared = await makeView(e.ctx, {
			...pbase,
			shared: true,
			name: "ps",
		});
		const wShared = await makeView(e.ctx, {
			...wbase,
			shared: true,
			name: "ws",
		});
		await removeMember(e.ctx, as(e.ana.id), e.ws, e.owner.id);

		const rows = await e.ctx.db.select().from(views);
		expect(rows.map((r) => r.id).sort()).toEqual(
			[pShared.id, wShared.id].sort(),
		);
		expect(rows.every((r) => r.ownerId === null)).toBe(true);
		expect(rows.some((r) => r.id === pPers.id || r.id === wPers.id)).toBe(
			false,
		);

		const projectViews = await listViews(e.ctx, as(e.other.id), {
			workspaceId: e.ws,
			projectId: e.project.id,
		});
		expect(projectViews).toMatchObject([
			{ id: pShared.id, ownerId: null, mine: false, canEdit: true },
		]);
		const guestProject = await listViews(e.ctx, as(e.guest.id), {
			workspaceId: e.ws,
			projectId: e.project.id,
		});
		expect(guestProject[0]?.canEdit).toBe(false);
		const asMember = await listViews(e.ctx, as(e.other.id), {
			workspaceId: e.ws,
			projectId: null,
		});
		expect(asMember[0]?.canEdit).toBe(false);
		const asAdmin = await listViews(e.ctx, as(e.ana.id), {
			workspaceId: e.ws,
			projectId: null,
		});
		expect(asAdmin[0]?.canEdit).toBe(true);
	});

	it("keeps grants and views of the person in their other workspaces", async () => {
		const e = await setup();
		const ws2 = await seedWorkspace(e.ctx);
		await seedMembership(e.ctx, { workspaceId: ws2.id, userId: e.owner.id });
		const { project: p2 } = await seedProject(e.ctx, {
			workspaceId: ws2.id,
			key: "OTH",
		});
		await e.ctx.db
			.insert(projectMembers)
			.values({ projectId: p2.id, userId: e.owner.id, createdAt: 1 });
		const mine2 = await makeView(e.ctx, {
			workspaceId: ws2.id,
			projectId: p2.id,
			ownerId: e.owner.id,
			name: "keep personal",
		});
		const shared2 = await makeView(e.ctx, {
			workspaceId: ws2.id,
			projectId: null,
			ownerId: e.owner.id,
			shared: true,
			name: "keep shared",
		});
		await makeView(e.ctx, {
			workspaceId: e.ws,
			projectId: e.project.id,
			ownerId: e.owner.id,
		});

		await removeMember(e.ctx, as(e.ana.id), e.ws, e.owner.id);

		const rows = await e.ctx.db.select().from(views);
		expect(rows.map((r) => r.id).sort()).toEqual([mine2.id, shared2.id].sort());
		expect(rows.every((r) => r.ownerId === e.owner.id)).toBe(true);
		expect(
			await e.ctx.db
				.select()
				.from(projectMembers)
				.where(eq(projectMembers.projectId, p2.id)),
		).toHaveLength(1);
		expect(
			await e.ctx.db
				.select()
				.from(memberships)
				.where(
					and(
						eq(memberships.workspaceId, ws2.id),
						eq(memberships.userId, e.owner.id),
					),
				),
		).toHaveLength(1);
	});
});

describe("caps", () => {
	const bulk = async (
		e: Env,
		n: number,
		over: {
			ownerId: string | null;
			shared: boolean;
			projectId?: string | null;
		},
	) => {
		for (let i = 0; i < n; i++)
			await makeView(e.ctx, {
				workspaceId: e.ws,
				projectId: e.project.id,
				...over,
				name: `v${i}`,
			});
	};

	it("allows MAX_VIEWS_PER_SCOPE shared views per scope, then conflict", async () => {
		const e = await setup();
		expect(MAX_VIEWS_PER_SCOPE).toBe(100);
		await bulk(e, 99, { ownerId: e.other.id, shared: true });
		const o = as(e.owner.id);
		await createView(e.ctx, o, e.input({ shared: true, name: "last" }));
		const err = await failure(
			createView(e.ctx, o, e.input({ shared: true, name: "one more" })),
		);
		expect(err?.code).toBe("conflict");
		expect(err?.text?.es).toMatch(/compartidas/);
		// Sharing an existing personal view hits the same cap; another scope is free.
		const p = await createView(e.ctx, o, e.input());
		expect(await code(updateView(e.ctx, o, p.id, { shared: true }))).toBe(
			"conflict",
		);
		expect(
			await code(
				createView(e.ctx, o, e.input({ projectId: null, shared: true })),
			),
		).toBe("ok");
	});

	it("caps personal views per owner and scope; shared ones and other owners do not count", async () => {
		const e = await setup();
		await bulk(e, 100, { ownerId: e.other.id, shared: true });
		await bulk(e, 99, { ownerId: e.owner.id, shared: false });
		await bulk(e, 100, { ownerId: e.other.id, shared: false });
		const o = as(e.owner.id);
		await createView(e.ctx, o, e.input({ name: "100th" }));
		const err = await failure(createView(e.ctx, o, e.input({ name: "101st" })));
		expect(err?.code).toBe("conflict");
		expect(err?.text?.es).toMatch(/personales/);
		expect(await code(createView(e.ctx, o, e.input({ projectId: null })))).toBe(
			"ok",
		);
	});

	it("un-sharing counts against the owner's personal cap", async () => {
		const e = await setup();
		await bulk(e, 100, { ownerId: e.owner.id, shared: false });
		const s = await makeView(e.ctx, {
			workspaceId: e.ws,
			projectId: e.project.id,
			ownerId: e.owner.id,
			shared: true,
		});
		expect(
			await code(updateView(e.ctx, as(e.owner.id), s.id, { shared: false })),
		).toBe("conflict");
	});
});

describe("archived projects", () => {
	it("are read and deleted, never created in or edited", async () => {
		const e = await setup();
		const o = as(e.owner.id);
		const v = await createView(e.ctx, o, e.input());
		await e.ctx.db
			.update(projects)
			.set({ archivedAt: 5 })
			.where(eq(projects.id, e.project.id));
		const scope = { workspaceId: e.ws, projectId: e.project.id };
		const listed = await listViews(e.ctx, o, scope);
		expect(listed).toHaveLength(1);
		// What cannot be edited does not say it can.
		expect(listed[0]?.canEdit).toBe(false);
		expect(await code(createView(e.ctx, o, e.input({ name: "n" })))).toBe(
			"conflict",
		);
		expect(await code(createView(e.ctx, o, e.input({ shared: true })))).toBe(
			"conflict",
		);
		expect(await code(updateView(e.ctx, o, v.id, { name: "n" }))).toBe(
			"conflict",
		);
		expect(await code(deleteView(e.ctx, o, v.id))).toBe("ok");
		expect(await e.ctx.db.select().from(views)).toHaveLength(0);
	});
});

describe("the public surface", () => {
	it("does not expose the unchecked cleanup of a leaving member's views", async () => {
		const core = await import("../index");
		expect("dropViewsOf" in core).toBe(false);
	});
});

describe("broken stored configs", () => {
	it.each([
		["not matching the schema", '{"layout":"nope"}'],
		["not JSON", "{oops"],
	])(
		"a config %s comes back as the default one, flagged",
		async (_n, config) => {
			const e = await setup();
			const base = {
				ownerId: e.owner.id,
				shared: true,
				config,
				workspaceId: e.ws,
			};
			await makeView(e.ctx, { ...base, projectId: e.project.id });
			await makeView(e.ctx, { ...base, projectId: null });
			const o = as(e.owner.id);
			const [p] = await listViews(e.ctx, o, {
				workspaceId: e.ws,
				projectId: e.project.id,
			});
			const [w] = await listViews(e.ctx, o, {
				workspaceId: e.ws,
				projectId: null,
			});
			expect(p).toMatchObject({
				broken: true,
				config: {
					layout: "list",
					filter: { conditions: [] },
					sort: { field: "rank", dir: "asc" },
					groupBy: "status",
				},
			});
			expect(w).toMatchObject({ broken: true, config: { groupBy: "project" } });
			// It can still be renamed and then fixed by saving a new config.
			const fixed = await updateView(e.ctx, o, p?.id ?? "", { config: CONFIG });
			expect(fixed.broken).toBe(false);
		},
	);
});

describe("create / update details", () => {
	it("two views may share a name; the DTO carries the stored data", async () => {
		const e = await setup();
		const o = as(e.owner.id);
		const a = await createView(e.ctx, o, e.input({ name: "  Same  " }));
		const b = await createView(e.ctx, o, e.input({ name: "Same" }));
		expect(a.name).toBe("Same");
		expect(a.id).not.toBe(b.id);
		expect(a).toMatchObject({
			workspaceId: e.ws,
			projectId: e.project.id,
			ownerId: e.owner.id,
			shared: false,
			mine: true,
			canEdit: true,
			broken: false,
			config: CONFIG,
		});
	});

	it("update changes only what is sent and moves updatedAt", async () => {
		const e = await setup();
		const o = as(e.owner.id);
		const v = await createView(e.ctx, o, e.input());
		e.ctx.advance(1000);
		const u = await updateView(e.ctx, o, v.id, { name: "New" });
		expect(u).toMatchObject({
			name: "New",
			config: CONFIG,
			createdAt: v.createdAt,
		});
		expect(u.updatedAt).toBe(v.updatedAt + 1000);
	});

	it("rejects an invalid config, an empty patch and unknown ids", async () => {
		const e = await setup();
		const o = as(e.owner.id);
		const bad = { ...CONFIG, layout: "nope" } as unknown as ViewConfig;
		expect(await code(createView(e.ctx, o, e.input({ config: bad })))).toBe(
			"validation",
		);
		const v = await createView(e.ctx, o, e.input());
		expect(await code(updateView(e.ctx, o, v.id, {}))).toBe("validation");
		expect(await code(updateView(e.ctx, o, "nope", { name: "x" }))).toBe(
			"not_found",
		);
		expect(await code(deleteView(e.ctx, o, "nope"))).toBe("not_found");
	});

	it("saves and loads a view filtered and grouped by type, and rejects an unknown type", async () => {
		const e = await setup();
		const o = as(e.owner.id);
		const config: ViewConfig = {
			...CONFIG,
			groupBy: "type",
			filter: {
				conditions: [
					{ field: "type", op: "is_not", values: ["epic"] },
					{ field: "epic", op: "is", values: ["none"] },
				],
			},
		};
		const v = await createView(e.ctx, o, e.input({ config }));
		expect(v.config).toEqual(config);
		expect(
			(await listViews(e.ctx, o, e.input())).map((x) => x.config),
		).toContainEqual(config);
		const bad = {
			...config,
			filter: { conditions: [{ field: "type", op: "is", values: ["saga"] }] },
		} as ViewConfig;
		expect(await code(createView(e.ctx, o, e.input({ config: bad })))).toBe(
			"validation",
		);
	});

	it("does not check the ids inside the filter", async () => {
		const e = await setup();
		const config: ViewConfig = {
			...CONFIG,
			filter: {
				conditions: [{ field: "status", op: "is", values: ["gone"] }],
			} as never,
		};
		expect(
			await code(createView(e.ctx, as(e.owner.id), e.input({ config }))),
		).toBe("ok");
	});
});

describe("lanes in a view config", () => {
	it("saves and returns lanes; a config without lanes still reads and saves", async () => {
		const e = await setup();
		const o = as(e.owner.id);
		for (const lanes of ["none", "assignee", "epic", "project"] as const) {
			const v = await createView(
				e.ctx,
				o,
				e.input({ name: lanes, config: { ...CONFIG, layout: "board", lanes } }),
			);
			expect(v.config.lanes).toBe(lanes);
		}
		const old = await createView(e.ctx, o, e.input({ name: "old" }));
		expect(old.config.lanes).toBeUndefined();
		// A stored config written before lanes existed is not broken.
		await makeView(e.ctx, {
			ownerId: e.owner.id,
			shared: true,
			config: JSON.stringify(CONFIG),
			workspaceId: e.ws,
			projectId: e.project.id,
		});
		const list = await listViews(e.ctx, o, {
			workspaceId: e.ws,
			projectId: e.project.id,
		});
		expect(list.every((v) => !v.broken)).toBe(true);
	});

	it("rejects an invalid lanes value as validation, on create and update", async () => {
		const e = await setup();
		const o = as(e.owner.id);
		const bad = { ...CONFIG, lanes: "owner" } as unknown as ViewConfig;
		expect(await code(createView(e.ctx, o, e.input({ config: bad })))).toBe(
			"validation",
		);
		const v = await createView(e.ctx, o, e.input());
		expect(await code(updateView(e.ctx, o, v.id, { config: bad }))).toBe(
			"validation",
		);
	});

	it("a stored config with an invalid lanes value comes back broken", async () => {
		const e = await setup();
		await makeView(e.ctx, {
			ownerId: e.owner.id,
			shared: true,
			config: JSON.stringify({ ...CONFIG, lanes: "nope" }),
			workspaceId: e.ws,
			projectId: e.project.id,
		});
		const [v] = await listViews(e.ctx, as(e.owner.id), {
			workspaceId: e.ws,
			projectId: e.project.id,
		});
		expect(v?.broken).toBe(true);
	});
});
