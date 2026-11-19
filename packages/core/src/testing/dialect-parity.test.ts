import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx";
import { aliasOf, asDb, dialectOf } from "../db/dialect";
import { users } from "../db/schema";
import { runTx } from "../db/tx";
import { listActivity } from "../services/activity";
import { getMe } from "../services/auth";
import { createComment } from "../services/comments";
import { listDependencies } from "../services/dependencies";
import { createLabel } from "../services/labels";
import { createProject } from "../services/projects";
import { addRelation } from "../services/relations";
import { getTask } from "../services/taskReads";
import { searchTasks } from "../services/taskSearch";
import { createTask, updateTask } from "../services/tasks";
import { seedMembership, seedSetup, seedUser } from "./fixtures";
import { createTestCtx, openPgliteTestDb } from "./harness";
import { as } from "./taskFixtures";

/** Ids in creation order, the same in both databases. */
function sequentialIds(): () => string {
	let n = 0;
	return () => {
		n += 1;
		return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
	};
}

/** The same collaborators over SQLite (libSQL) and PostgreSQL (PGlite). */
async function bothDialects() {
	const sqlite = await createTestCtx({ newId: sequentialIds() });
	const postgres = await createTestCtx({
		db: asDb(await openPgliteTestDb()),
		dialect: "postgres",
		newId: sequentialIds(),
	});
	return { sqlite, postgres };
}

const BOB = "00000000-0000-4000-8000-0000000000b0";

/** Writes the same rows through the services and reads them back with the basic reads. */
async function scenario(ctx: Ctx) {
	const { user: ana, workspace } = await seedSetup(ctx);
	await seedUser(ctx, { id: BOB, name: "bob", email: "bob@equipo.com" });
	await seedMembership(ctx, { workspaceId: workspace.id, userId: BOB });
	const project = await createProject(ctx, as(ana.id), workspace.id, {
		name: "Pulso",
		key: "PUL",
	});
	// Names that sort differently by bytes and by language.
	const zeta = await createLabel(ctx, as(ana.id), workspace.id, {
		name: "Zeta",
		color: "blue",
	});
	const alfa = await createLabel(ctx, as(ana.id), workspace.id, {
		name: "alfa",
		color: "red",
	});
	const first = await createTask(ctx, as(ana.id), {
		projectId: project.id,
		title: "Árbol de decisiones",
		priority: "high",
		assigneeIds: [ana.id, BOB],
		primaryAssigneeId: BOB,
		labelIds: [zeta.id, alfa.id],
		estimate: 3,
		dueDate: "2026-01-10",
	});
	const second = await createTask(ctx, as(ana.id), {
		projectId: project.id,
		title: "zanahoria",
	});
	await createTask(ctx, as(ana.id), { projectId: project.id, title: "Zorro" });
	await addRelation(ctx, as(ana.id), first.id, {
		type: "blocks",
		taskId: second.id,
	});
	await createComment(ctx, as(ana.id), first.id, { body: "Hola @bob" });
	await updateTask(ctx, as(ana.id), first.id, { estimate: 5 });

	const search = (extra: object = {}) =>
		searchTasks(ctx, as(ana.id), {
			workspaceId: workspace.id,
			filter: { conditions: [] },
			sort: { field: "title", dir: "asc" },
			today: "2026-01-01",
			limit: 50,
			...extra,
		});
	return {
		me: await getMe(ctx, as(ana.id)),
		task: await getTask(ctx, as(ana.id), workspace.id, "PUL-1"),
		byTitle: await search(),
		byRank: await search({ sort: { field: "rank", dir: "desc" } }),
		bobsLane: await search({ within: { field: "owner", key: BOB } }),
		activity: await listActivity(ctx, as(ana.id), first.id),
		dependencies: await listDependencies(ctx, as(ana.id), project.id),
	};
}

/** `newOrderedId` counts per process: keep the id, drop the counter. Cursors encode them. */
function comparable(value: unknown): unknown {
	return JSON.parse(JSON.stringify(value), (key, v: unknown) => {
		if (key === "nextCursor") return v === null ? null : "cursor";
		if (typeof v === "string")
			return v.replace(/^[0-9a-z]{10}-(?=[0-9a-f]{8}-)/, "");
		return v;
	});
}

/** Every leaf's JS type, so `1` and `"1"`, `true` and `1`, or `null` and `undefined` differ. */
function types(value: unknown): unknown {
	if (value === null) return "null";
	if (Array.isArray(value)) return value.map(types);
	if (typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [k, types(v)]),
		);
	return typeof value;
}

describe("SQLite and PostgreSQL give the same answers", () => {
	it("tells the two dialects apart, inside a transaction too", async () => {
		const { sqlite, postgres } = await bothDialects();
		expect(dialectOf(sqlite.db)).toBe("sqlite");
		expect(dialectOf(postgres.db)).toBe("postgres");
		expect(await runTx(sqlite, async (tx) => dialectOf(tx))).toBe("sqlite");
		expect(await runTx(postgres, async (tx) => dialectOf(tx))).toBe("postgres");
	});

	it("joins a table to itself through aliasOf in both", async () => {
		for (const ctx of Object.values(await bothDialects())) {
			const { user } = await seedSetup(ctx);
			const other = aliasOf(ctx.db, users, "other_user");
			const rows = await ctx.db
				.select({ id: users.id, otherName: other.name })
				.from(users)
				.innerJoin(other, eq(other.id, users.id));
			expect(rows).toEqual([{ id: user.id, otherName: "Ana" }]);
		}
	});

	it("the basic reads return equal objects, JS types included", async () => {
		const { sqlite, postgres } = await bothDialects();
		const fromSqlite = await scenario(sqlite);
		const fromPostgres = await scenario(postgres);

		// The scenario really reached the interesting values.
		expect(fromSqlite.task.estimate).toBe(5);
		expect(fromSqlite.me.user.isInstanceAdmin).toBe(true);
		// Titles sort by their normalized text (no accents, lowercase).
		expect(fromSqlite.byTitle.items.map((t) => t.title)).toEqual([
			"Árbol de decisiones",
			"zanahoria",
			"Zorro",
		]);
		expect(fromSqlite.bobsLane.items.map((t) => t.ref)).toEqual(["PUL-1"]);
		expect(fromSqlite.dependencies.dependencies).toHaveLength(1);

		expect(comparable(fromPostgres)).toEqual(comparable(fromSqlite));
		expect(types(comparable(fromPostgres))).toEqual(
			types(comparable(fromSqlite)),
		);
	});

	it("reads instants, counters and flags back as numbers and booleans", async () => {
		const { postgres } = await bothDialects();
		await seedSetup(postgres);
		const [user] = await postgres.db
			.select({
				createdAt: users.createdAt,
				admin: users.isInstanceAdmin,
				digest: users.digestEnabled,
				hour: users.digestHour,
				disabledAt: users.disabledAt,
			})
			.from(users);
		expect(user).toEqual({
			createdAt: postgres.now(),
			admin: true,
			digest: false,
			hour: 8,
			disabledAt: null,
		});
	});
});

const SERVICES = join(fileURLToPath(import.meta.url), "../../services");

function* serviceFiles(dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) yield* serviceFiles(path);
		else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
			yield path;
	}
}

/** A statement that runs a query on a database or transaction handle. */
const QUERY =
	/\b(?:db|tx)\s*\.\s*(?:select|selectDistinct|insert|update|delete|with)\b/;

/** What the SQLite type `Db` allows but PostgreSQL does not have. */
function sqliteOnly(source: string): string[] {
	const found: string[] = [];
	if (/from\s+["']drizzle-orm\/sqlite-core["']/.test(source))
		found.push('import from "drizzle-orm/sqlite-core" (use db/dialect)');
	if (/\b(?:db|tx)\.(?:run|all|get|values)\(/.test(source))
		found.push("db.run/all/get/values (raw SQL goes in db/dialect.ts)");
	for (const statement of source.split(";")) {
		// From where the query starts: `for (const x of map.values()) await tx.update(…)` is fine.
		const start = statement.search(QUERY);
		if (start < 0) continue;
		const query = statement.slice(start);
		const run = query.match(/\.(?:get|all|run|values)\(\s*\)/);
		if (run) found.push(`${run[0]} on a query`);
		const limited = query.match(
			/\.(?:update|delete)\([^)]*\)[\s\S]{0,200}?\.(?:limit|orderBy)\(/,
		);
		if (limited) found.push("update/delete with limit or orderBy");
	}
	return found;
}

describe("services use only what both dialects have", () => {
	it("flags the SQLite-only builder calls", () => {
		expect(
			sqliteOnly('import { alias } from "drizzle-orm/sqlite-core";'),
		).toHaveLength(1);
		expect(
			sqliteOnly("const r = await ctx.db.select().from(t).get();"),
		).toHaveLength(1);
		expect(
			sqliteOnly("await tx.update(t).set(v).where(w).limit(1);"),
		).toHaveLength(1);
		expect(
			sqliteOnly("await tx.delete(t).where(w).orderBy(t.id);"),
		).toHaveLength(1);
		expect(sqliteOnly("await ctx.db.all(sql`select 1`);")).toHaveLength(1);
		expect(sqliteOnly("await tx.run(sql`delete from t`);")).toHaveLength(1);
		// A Map's values() is not a query.
		expect(sqliteOnly("const list = [...byId.values()];")).toEqual([]);
		expect(
			sqliteOnly("for (const g of groups.values()) await tx.update(t).set(v);"),
		).toEqual([]);
	});

	it("no service uses them", () => {
		const hits = [...serviceFiles(SERVICES)].flatMap((file) =>
			sqliteOnly(readFileSync(file, "utf8")).map(
				(what) => `${relative(SERVICES, file)}: ${what}`,
			),
		);
		expect(hits).toEqual([]);
	});
});
