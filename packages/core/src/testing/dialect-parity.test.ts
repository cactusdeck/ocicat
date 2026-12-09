import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx";
import { aliasOf, dialectOf } from "../db/dialect";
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
import { createTestCtx } from "./harness";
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
	const sqlite = await createTestCtx({
		dialect: "sqlite",
		newId: sequentialIds(),
	});
	const postgres = await createTestCtx({
		dialect: "postgres",
		newId: sequentialIds(),
	});
	return { sqlite, postgres };
}

const BOB = "00000000-0000-4000-8000-0000000000b0";

/** Writes the same rows through the services and reads them back with the basic reads. */
async function scenario(ctx: Ctx) {
	const { user: ana, workspace } = await seedSetup(ctx);
	await seedUser(ctx, { id: BOB, name: "bob", email: "bob@team.com" });
	await seedMembership(ctx, { workspaceId: workspace.id, userId: BOB });
	const project = await createProject(ctx, as(ana.id), workspace.id, {
		name: "Ocicat",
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
	await createComment(ctx, as(ana.id), first.id, { body: "Hello @bob" });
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

// Starting a PGlite takes seconds on a loaded machine.
describe("SQLite and PostgreSQL give the same answers", {
	timeout: 30_000,
}, () => {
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

const CORE = join(fileURLToPath(import.meta.url), "../..");

/** Where SQLite's own API may appear: the schema, its types and the dialect seam. */
const SQLITE_HOMES = ["db/schema.ts", "db/types.ts", "db/dialect.ts"];
/** The only modules allowed to run raw SQL. */
const RAW_SQL_HOMES = ["db/dialect.ts", "db/migrate.ts"];

/** Every module of core that can query: all but tests and the test helpers. */
function* coreModules(dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== "testing" && entry.name !== "node_modules")
				yield* coreModules(path);
		} else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
			yield path;
	}
}

/** Keywords after which a `/` starts a regular expression, not a division. */
const BEFORE_REGEX =
	/(?:^|[^\w$])(?:return|typeof|case|in|of|void|throw|await|yield|else|do)$/;

/**
 * The code alone: comments go, string and regex literals become empty, and a
 * template keeps only its interpolations, each as `(…)`. What is left has
 * balanced brackets and every call chain, whatever its length or line breaks.
 */
function codeOf(source: string): string {
	let out = "";
	let i = 0;
	let braces = 0;
	// Brace depth at each open `${`: its `}` goes back into the template.
	const interpolations: number[] = [];
	const template = () => {
		for (;;) {
			const c = source[i];
			if (c === undefined) return;
			if (c === "\\") i += 2;
			else if (c === "`") {
				i += 1;
				out += "`";
				return;
			} else if (c === "$" && source[i + 1] === "{") {
				i += 2;
				interpolations.push(braces);
				out += "(";
				return;
			} else i += 1;
		}
	};
	while (i < source.length) {
		const c = source[i] ?? "";
		const next = source[i + 1];
		if (c === "/" && next === "/") {
			while (i < source.length && source[i] !== "\n") i += 1;
		} else if (c === "/" && next === "*") {
			const close = source.indexOf("*/", i + 2);
			i = close < 0 ? source.length : close + 2;
			out += " ";
		} else if (c === '"' || c === "'") {
			for (i += 1; i < source.length && source[i] !== c; i += 1)
				if (source[i] === "\\") i += 1;
			i += 1;
			out += '""';
		} else if (c === "`") {
			i += 1;
			out += "`";
			template();
		} else if (
			c === "}" &&
			interpolations.length > 0 &&
			interpolations.at(-1) === braces
		) {
			interpolations.pop();
			i += 1;
			out += ")";
			template();
		} else if (
			c === "/" &&
			(/[(,=:[!&|?{};+\-*%<>~^]$|^$/.test(out.trimEnd()) ||
				BEFORE_REGEX.test(out.trimEnd()))
		) {
			let inClass = false;
			for (i += 1; i < source.length; i += 1) {
				const r = source[i];
				if (r === "\\") i += 1;
				else if (r === "[") inClass = true;
				else if (r === "]") inClass = false;
				else if (r === "/" && !inClass) break;
			}
			i += 1;
			while (/[a-z]/.test(source[i] ?? "")) i += 1;
			out += "/r/";
		} else {
			if (c === "{") braces += 1;
			if (c === "}") braces -= 1;
			out += c;
			i += 1;
		}
	}
	return out;
}

const PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/** The index just past the bracket that closes the one at `open`, or -1. */
function closing(code: string, open: number): number {
	const stack: string[] = [];
	for (let i = open; i < code.length; i += 1) {
		const c = code[i] ?? "";
		const close = PAIRS[c];
		if (close) stack.push(close);
		else if (c === ")" || c === "]" || c === "}") {
			if (stack.pop() !== c) return -1;
			if (stack.length === 0) return i + 1;
		}
	}
	return -1;
}

/** Whether every bracket of `code` is closed by its own kind, in order. */
function balanced(code: string): boolean {
	const stack: string[] = [];
	for (const c of code) {
		const close = PAIRS[c];
		if (close) stack.push(close);
		else if ((c === ")" || c === "]" || c === "}") && stack.pop() !== c)
			return false;
	}
	return stack.length === 0;
}

type Link = { name: string; args: string | null };

/**
 * The calls chained after a builder call (`.update(t)` → `.set(v)` → `.where(w)`
 * → …), on any handle and across lines. Arguments are skipped whole, so a
 * subquery inside `.where(…)` is its own chain, not part of this one.
 */
function chainAfter(code: string, at: number): Link[] {
	const links: Link[] = [];
	let i = at;
	for (;;) {
		const m = /^\s*!?\s*\??\.\s*([\w$]+)\s*/.exec(code.slice(i));
		if (!m) return links;
		const name = m[1] ?? "";
		i += m[0].length;
		if (code[i] !== "(") {
			links.push({ name, args: null });
			continue;
		}
		const end = closing(code, i);
		if (end < 0) return links;
		links.push({ name, args: code.slice(i + 1, end - 1).trim() });
		i = end;
	}
}

const BUILDER = /\.\s*(select|selectDistinct|insert|update|delete)\s*\(/g;

/** What the SQLite type `Db` allows but PostgreSQL does not have. */
function sqliteOnly(
	source: string,
	{ sqliteHome = false, rawSqlHome = false } = {},
): string[] {
	const found: string[] = [];
	if (!sqliteHome && /from\s+["']drizzle-orm\/sqlite-core["']/.test(source))
		found.push('import from "drizzle-orm/sqlite-core" (use db/dialect)');
	const code = codeOf(source);
	if (
		!rawSqlHome &&
		/\.\s*(?:run|all|get|values|execute)\s*\(\s*sql\b/.test(code)
	)
		found.push("raw SQL (it goes in db/dialect.ts)");
	for (const m of code.matchAll(BUILDER)) {
		const head = m[1] ?? "";
		const open = (m.index ?? 0) + m[0].length - 1;
		const end = closing(code, open);
		if (end < 0) continue;
		for (const link of chainAfter(code, end)) {
			if (["get", "all", "run"].includes(link.name) && link.args !== null)
				found.push(`.${link.name}() on a query`);
			if (link.name === "values" && link.args === "")
				found.push(".values() on a query");
			if (
				(head === "update" || head === "delete") &&
				(link.name === "limit" || link.name === "orderBy")
			)
				found.push(`${head}() with .${link.name}()`);
		}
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

	it("flags them on any handle and in a statement of any length", () => {
		// A savepoint (`tx.transaction(async (sp) => …)`) is a handle too.
		expect(
			sqliteOnly("const row = await sp.select().from(t).where(w).get();"),
		).toHaveLength(1);
		expect(sqliteOnly("await sp.update(t).set(v).limit(1);")).toHaveLength(1);
		expect(
			sqliteOnly("await (tx ?? ctx.db).delete(t).where(w).orderBy(t.id);"),
		).toHaveLength(1);
		const longSet = `{ ${"someColumnName: someValue, ".repeat(20)} }`;
		expect(
			sqliteOnly(`await tx.update(t).set(${longSet}).where(w).limit(1);`),
		).toHaveLength(1);
		expect(
			sqliteOnly(
				`const x = await db.select({ a: t.a }).from(t).where(and(${"eq(t.a, 1), ".repeat(30)})).get();`,
			),
		).toHaveLength(1);
		// Inside an interpolation, after a regular expression with a parenthesis, across lines.
		expect(
			sqliteOnly(
				"const re = /\\(/; const q = sql`x $" + "{sp.select().from(t).all()}`;",
			),
		).toHaveLength(1);
		expect(
			sqliteOnly(
				"await sp\n\t.update(t)\n\t.set(v)\n\t.where(w)\n\t.limit(1);",
			),
		).toHaveLength(1);
		expect(sqliteOnly("await sp.run(sql`delete from t`);")).toHaveLength(1);
	});

	it("does not flag what is not a query", () => {
		// A subquery may be ordered and limited inside an update.
		expect(
			sqliteOnly(
				"await tx.update(t).set(v).where(inArray(t.id, tx.select({ id: t.id }).from(t).orderBy(t.id).limit(5)));",
			),
		).toEqual([]);
		expect(sqliteOnly("const d = hash.update(x).digest();")).toEqual([]);
		expect(sqliteOnly("seen.delete(k); const v = seen.get(k);")).toEqual([]);
		expect(sqliteOnly("// await tx.select().from(t).get();")).toEqual([]);
		expect(sqliteOnly("const s = 'tx.update(t).limit(1)';")).toEqual([]);
		expect(
			sqliteOnly("await tx.insert(t).values(rows).onConflictDoNothing();"),
		).toEqual([]);
	});

	it("no module of core uses them", () => {
		const modules = [...coreModules(CORE)].map((file) => ({
			name: relative(CORE, file).split("\\").join("/"),
			source: readFileSync(file, "utf8"),
		}));
		expect(modules.map((m) => m.name)).toContain("policy.ts");
		expect(modules.map((m) => m.name)).toContain("services/undo.ts");
		// The scanner reads the real code right: every module's brackets pair up.
		expect(
			modules.filter((m) => !balanced(codeOf(m.source))).map((m) => m.name),
		).toEqual([]);
		const hits = modules.flatMap((m) =>
			sqliteOnly(m.source, {
				sqliteHome: SQLITE_HOMES.includes(m.name),
				rawSqlHome: RAW_SQL_HOMES.includes(m.name),
			}).map((what) => `${m.name}: ${what}`),
		);
		expect(hits).toEqual([]);
	});
});
