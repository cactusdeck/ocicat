import {
	COLOR_NAMES,
	DEFAULT_LOCALE,
	generateNKeysBetween,
	IMPORT_CHUNK_COMMENTS,
	IMPORT_CHUNK_COMMENTS_PG,
	IMPORT_CHUNK_TASKS,
	IMPORT_CHUNK_TASKS_PG,
	IMPORT_SKIPPED_MAX,
	IMPORT_SOURCE_NAMES,
	type ImportResult,
	type ImportSource,
	type Locale,
	normalizeSearch,
	type StatusCategory,
	storedText,
	type Text,
} from "@cactusdeck/pulso-shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { type Dialect, dialectOf } from "../db/dialect";
import {
	comments,
	importItems,
	importJobs,
	labels,
	memberships,
	projects,
	taskAssignees,
	taskLabels,
	tasks,
	users,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import {
	formatCount,
	type ImportBundle,
	type ImportComment,
	type ImportTask,
} from "../import/model";
import { type EventInput, recordTaskEvents } from "./events";
import { newOrderedId } from "./orderedId";
import { announce, importEvent, projectEvent } from "./realtime";

/**
 * The import writer (C12): turns a reviewed bundle into tasks, piece by piece.
 * It does not go through `createTask` or `createComment`: an import keeps the
 * source's numbers order, dates and authors, and sends no notice, mail,
 * webhook or wake-up. Each piece is one transaction of at most
 * `IMPORT_CHUNK_TASKS` tasks and `IMPORT_CHUNK_COMMENTS` comments (fewer on
 * PostgreSQL: `importChunkSizes`); the job's `cursor` moves in that same
 * transaction, so a restart resumes exactly where the last committed piece
 * left off, and `import_items` maps the source's ids to the new ones.
 */

export type ImportChunkSizes = { tasks: number; comments: number };

/**
 * How much one piece writes on each database. A database never changes
 * dialect, so a restarted import finds the same plan.
 */
export function importChunkSizes(dialect: Dialect): ImportChunkSizes {
	return CHUNK_SIZES[dialect];
}

/** One object per dialect: the plan cache compares them by identity. */
const CHUNK_SIZES: Record<Dialect, ImportChunkSizes> = {
	sqlite: Object.freeze({
		tasks: IMPORT_CHUNK_TASKS,
		comments: IMPORT_CHUNK_COMMENTS,
	}),
	postgres: Object.freeze({
		tasks: IMPORT_CHUNK_TASKS_PG,
		comments: IMPORT_CHUNK_COMMENTS_PG,
	}),
};

/** What `startImport` stores: the admin's choices with the ids it created. */
export type ImportMapping = {
	/** When the import started: the date of a task the source does not date. */
	startedAt: number;
	/**
	 * The language of what the import writes into tasks and comments (where
	 * they came from, a missing title, who wrote a comment). Older mappings
	 * have none: {@link DEFAULT_LOCALE}.
	 */
	locale?: Locale;
	projects: {
		externalId: string;
		id: string;
		key: string;
		name: string;
		/** The first not-started status, for a task whose status is unknown. */
		fallbackStatusId: string;
	}[];
	statuses: {
		projectExternalId: string;
		externalId: string;
		id: string;
		category: StatusCategory;
	}[];
	/** Source person → member (only the ones the admin mapped). */
	people: { externalId: string; memberId: string }[];
};

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 50_000;
const COMMENT_MAX = 10_000;
const LABELS_MAX = 20;
const LABEL_NAME_MAX = 40;
const NO_TITLE: Text = { es: "(sin título)", en: "(untitled)" };
const RULE = "\n\n---\n\n";

type Link = { parentExt: string; field: "parentId" | "epicId" };

type PlannedTask = {
	task: ImportTask;
	projectExt: string;
	createdAt: number;
	/** The piece that writes it. */
	chunk: number;
	/** Comments worth writing (not blank), oldest first. */
	comments: ImportComment[];
	link: Link | null;
};

type Unit =
	| { kind: "task"; p: PlannedTask }
	/** `split`: written in a later piece than its task (it then has its own item). */
	| {
			kind: "comments";
			p: PlannedTask;
			from: number;
			to: number;
			split: boolean;
	  }
	/** A parent or epic written in a later piece than its child. */
	| { kind: "link"; p: PlannedTask; link: Link }
	| { kind: "skip"; ref: string; reason: Text };

type Plan = {
	chunks: Unit[][];
	names: Map<string, string>;
};

const instant = (iso: string | null): number | null => {
	if (iso === null) return null;
	const t = Date.parse(iso);
	return Number.isFinite(t) ? t : null;
};

export const sourceRef = (task: ImportTask): string =>
	task.externalRef ?? task.externalId;

const taskKey = (ext: string) => `task:${ext}`;
const commentsKey = (ext: string, from: number) => `comments:${ext}:${from}`;

/** Cuts `text` to `max` characters ending in "…", never splitting a surrogate pair. */
export function cut(text: string, max: number): string {
	if (text.length <= max) return text;
	let head = text.slice(0, max - 1);
	const last = head.charCodeAt(head.length - 1);
	if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
	return `${head}…`;
}

/** A `<@id>` in imported text is the source's, never a mention of ours. */
export const escapeMentions = (text: string): string =>
	text.replaceAll("<@", "<\\@");

const writable = (task: ImportTask) =>
	task.comments.filter((c) => c.body.trim() !== "");

/**
 * The pieces of an import, the same every time for the same file and choices
 * (a restart reads the file again and must find the same plan). Tasks go
 * project by project, oldest first (file order on ties), which also gives
 * their numbers. A parent written before its child, or in the same piece, is
 * set with the child; one written later waits for the final pieces.
 */
export function buildPlan(
	bundle: ImportBundle,
	mapping: ImportMapping,
	size: ImportChunkSizes,
): Plan {
	const byProject = new Map(bundle.projects.map((p) => [p.externalId, p]));
	const planned: PlannedTask[] = [];
	for (const target of mapping.projects) {
		const project = byProject.get(target.externalId);
		if (!project) continue;
		const list = project.tasks.map((task, file) => ({
			file,
			p: {
				task,
				projectExt: project.externalId,
				createdAt: instant(task.createdAt) ?? mapping.startedAt,
				chunk: 0,
				comments: writable(task),
				link: null,
			} satisfies PlannedTask as PlannedTask,
		}));
		list.sort((a, b) => a.p.createdAt - b.p.createdAt || a.file - b.file);
		for (const { p } of list) planned.push(p);
	}

	const chunks: Unit[][] = [];
	let chunk: Unit[] = [];
	let taskCount = 0;
	let commentCount = 0;
	const flush = () => {
		if (chunk.length > 0) chunks.push(chunk);
		chunk = [];
		taskCount = 0;
		commentCount = 0;
	};
	for (const p of planned) {
		if (taskCount >= size.tasks) flush();
		p.chunk = chunks.length;
		chunk.push({ kind: "task", p });
		taskCount++;
		for (let from = 0; from < p.comments.length; ) {
			if (commentCount >= size.comments) flush();
			const to = Math.min(
				p.comments.length,
				from + size.comments - commentCount,
			);
			chunk.push({
				kind: "comments",
				p,
				from,
				to,
				split: chunks.length !== p.chunk,
			});
			commentCount += to - from;
			from = to;
		}
	}
	flush();

	const everywhere = new Map<string, ImportTask>();
	for (const project of bundle.projects)
		for (const task of project.tasks) everywhere.set(task.externalId, task);
	const byExt = new Map(planned.map((p) => [p.task.externalId, p]));
	const parentOf = new Map<string, string>();
	const closesCycle = (child: string, parent: string) => {
		for (
			let cur: string | undefined = parent, steps = 0;
			cur !== undefined && steps <= planned.length;
			cur = parentOf.get(cur), steps++
		)
			if (cur === child) return true;
		return false;
	};
	const later: Unit[] = [];
	for (const p of planned) {
		const parentExt = p.task.parentExternalId;
		if (parentExt === null) continue;
		const parent = byExt.get(parentExt);
		const parentRef = (() => {
			const t = parent?.task ?? everywhere.get(parentExt);
			return t ? sourceRef(t) : parentExt;
		})();
		const skip = (reason: Text) =>
			chunks[p.chunk]?.push({ kind: "skip", ref: sourceRef(p.task), reason });
		if (!parent || parent.projectExt !== p.projectExt) {
			skip({
				es: `Su padre está en otro proyecto (${parentRef}); se importó sin padre.`,
				en: `Its parent is in another project (${parentRef}); it was imported without a parent.`,
			});
			continue;
		}
		let link: Link;
		if (parent.task.type === "epic") {
			if (p.task.type === "epic") {
				skip({
					es: `Una épica no puede tener épica (${parentRef}); se importó sin ella.`,
					en: `An epic cannot have an epic (${parentRef}); it was imported without one.`,
				});
				continue;
			}
			link = { parentExt, field: "epicId" };
		} else {
			if (closesCycle(p.task.externalId, parentExt)) {
				skip({
					es: `Su padre (${parentRef}) cerraría un ciclo; se importó sin padre.`,
					en: `Its parent (${parentRef}) would make a loop; it was imported without a parent.`,
				});
				continue;
			}
			parentOf.set(p.task.externalId, parentExt);
			link = { parentExt, field: "parentId" };
		}
		if (parent.chunk <= p.chunk) p.link = link;
		else later.push({ kind: "link", p, link });
	}
	for (let i = 0; i < later.length; i += size.tasks)
		chunks.push(later.slice(i, i + size.tasks));

	return {
		chunks,
		names: new Map(
			bundle.people.map((person) => [person.externalId, person.name]),
		),
	};
}

/** One plan per bundle in memory and choices, so each piece does not sort 20,000 tasks again. */
const plans = new WeakMap<
	ImportBundle,
	{ mapping: string; size: ImportChunkSizes; plan: Plan }
>();

function planFor(
	bundle: ImportBundle,
	raw: string,
	size: ImportChunkSizes,
): Plan {
	const hit = plans.get(bundle);
	if (hit?.mapping === raw && hit.size === size) return hit.plan;
	const plan = buildPlan(bundle, JSON.parse(raw) as ImportMapping, size);
	plans.set(bundle, { mapping: raw, size, plan });
	return plan;
}

/**
 * A stored result. A reason stored as plain text (older rows) stands for both
 * languages.
 */
export function parseResult(raw: string | null): ImportResult {
	const empty: ImportResult = {
		projects: [],
		created: 0,
		comments: 0,
		skipped: [],
	};
	if (raw === null) return empty;
	let stored: ImportResult;
	try {
		stored = { ...empty, ...(JSON.parse(raw) as ImportResult) };
	} catch {
		return empty;
	}
	return {
		...stored,
		skipped: Array.isArray(stored.skipped)
			? stored.skipped.map((s) => ({
					ref: s.ref,
					reason: storedText(s.reason) ?? { es: "", en: "" },
				}))
			: [],
	};
}

/** A removed file is logged when it fails; the orphan sweep takes it later. */
export async function removeImportFile(ctx: Ctx, key: string): Promise<void> {
	await ctx.files
		.delete(key)
		.catch((e: unknown) =>
			ctx.log.warn(
				`[pulso] could not remove import file ${key}: ${e instanceof Error ? e.message : String(e)}`,
			),
		);
}

/**
 * Writes the next piece of a started import and moves its cursor, in one
 * transaction. "done" once nothing is left, or when the import is no longer
 * running (cancelled, failed, unknown): the runner then drops the bundle.
 * `bundle` must be the job's file as read by `loadImportBundle`.
 */
export async function runImportChunk(
	ctx: Ctx,
	jobId: string,
	bundle: ImportBundle,
): Promise<"more" | "done"> {
	const { outcome, finishedFile } = await runTx(ctx, async (tx) => {
		const [job] = await tx
			.select()
			.from(importJobs)
			.where(eq(importJobs.id, jobId))
			.limit(1);
		if (
			!job ||
			job.mapping === null ||
			(job.state !== "queued" && job.state !== "running")
		)
			return { outcome: "done" as const, finishedFile: null };
		const mapping = JSON.parse(job.mapping) as ImportMapping;
		const plan = planFor(
			bundle,
			job.mapping,
			importChunkSizes(dialectOf(ctx.db)),
		);
		const result = parseResult(job.result);
		const touched = new Set<string>();
		const units = plan.chunks[job.cursor];
		if (units)
			await writeChunk(ctx, tx, {
				job,
				mapping,
				plan,
				units,
				result,
				touched,
			});
		const cursor = job.cursor + 1;
		const finished = cursor >= plan.chunks.length;
		await tx
			.update(importJobs)
			.set({
				state: finished ? "done" : "running",
				cursor,
				done: result.created,
				result: JSON.stringify(result),
				...(finished ? { finishedAt: ctx.now(), storageKey: null } : {}),
			})
			.where(eq(importJobs.id, job.id));
		const system: Actor = { kind: "system" };
		for (const projectId of touched)
			announce(
				tx,
				projectEvent(
					"updated",
					{ id: projectId, workspaceId: job.workspaceId },
					system,
					ctx,
				),
			);
		if (job.createdBy) announce(tx, importEvent(job, ctx), job.createdBy);
		return {
			outcome: finished ? ("done" as const) : ("more" as const),
			finishedFile: finished ? job.storageKey : null,
		};
	});
	if (finishedFile !== null) await removeImportFile(ctx, finishedFile);
	return outcome;
}

type ChunkInput = {
	job: typeof importJobs.$inferSelect;
	mapping: ImportMapping;
	plan: Plan;
	units: Unit[];
	result: ImportResult;
	touched: Set<string>;
};

/** Reads `keys` of `import_items` in batches small enough for any database. */
async function knownItems(
	tx: Tx,
	importId: string,
	keys: string[],
): Promise<Map<string, string>> {
	const known = new Map<string, string>();
	for (let i = 0; i < keys.length; i += 500) {
		const rows = await tx
			.select({ key: importItems.key, internalId: importItems.internalId })
			.from(importItems)
			.where(
				and(
					eq(importItems.importId, importId),
					inArray(importItems.key, keys.slice(i, i + 500)),
				),
			);
		for (const r of rows) known.set(r.key, r.internalId);
	}
	return known;
}

async function insertInBatches<T extends Record<string, unknown>>(
	rows: T[],
	size: number,
	insert: (batch: T[]) => Promise<unknown>,
): Promise<void> {
	for (let i = 0; i < rows.length; i += size)
		await insert(rows.slice(i, i + size));
}

async function writeChunk(ctx: Ctx, tx: Tx, input: ChunkInput): Promise<void> {
	const { job, mapping, plan, units, result, touched } = input;
	const source = job.source as ImportSource;
	const sourceName = IMPORT_SOURCE_NAMES[source];
	const locale = mapping.locale ?? DEFAULT_LOCALE;
	const projectIdOf = new Map(mapping.projects.map((p) => [p.externalId, p]));

	const lookup = new Set<string>();
	for (const u of units) {
		if (u.kind === "skip") continue;
		lookup.add(taskKey(u.p.task.externalId));
		if (u.kind === "task" && u.p.link) lookup.add(taskKey(u.p.link.parentExt));
		if (u.kind === "link") lookup.add(taskKey(u.link.parentExt));
		if (u.kind === "comments" && u.split)
			lookup.add(commentsKey(u.p.task.externalId, u.from));
	}
	const known = await knownItems(tx, job.id, [...lookup]);

	// Tasks not written yet get their ids first, so a parent in the same piece is found.
	const fresh = units.flatMap((u) =>
		u.kind === "task" && !known.has(taskKey(u.p.task.externalId)) ? [u.p] : [],
	);
	const freshIds = new Set<string>();
	for (const p of fresh) {
		const id = ctx.newId();
		known.set(taskKey(p.task.externalId), id);
		freshIds.add(id);
	}
	const people = await validPeople(tx, job.workspaceId, mapping);
	if (fresh.length > 0)
		await writeTasks(ctx, tx, {
			fresh,
			known,
			mapping,
			plan,
			people,
			sourceName,
			locale,
			workspaceId: job.workspaceId,
			projectIdOf,
			result,
			touched,
			importId: job.id,
		});

	// Comments: with their task, or in their own later piece.
	const commentRows: (typeof comments.$inferInsert)[] = [];
	const splitItems: (typeof importItems.$inferInsert)[] = [];
	for (const u of units) {
		if (u.kind !== "comments") continue;
		const taskId = known.get(taskKey(u.p.task.externalId));
		if (taskId === undefined) continue;
		if (u.split) {
			const key = commentsKey(u.p.task.externalId, u.from);
			if (known.has(key)) continue;
			splitItems.push({ importId: job.id, key, internalId: taskId });
		} else if (!freshIds.has(taskId)) continue;
		for (const c of u.p.comments.slice(u.from, u.to))
			commentRows.push(
				commentRow(ctx, c, taskId, u.p.createdAt, people, plan.names, locale),
			);
		const target = projectIdOf.get(u.p.projectExt);
		if (target) touched.add(target.id);
	}
	await insertInBatches(commentRows, 500, (batch) =>
		tx.insert(comments).values(batch),
	);
	await insertInBatches(splitItems, 500, (batch) =>
		tx.insert(importItems).values(batch),
	);
	result.comments += commentRows.length;

	// Parents and epics written after their children.
	const groups = new Map<
		string,
		{ field: Link["field"]; parent: string; children: string[] }
	>();
	for (const u of units) {
		if (u.kind !== "link") continue;
		const child = known.get(taskKey(u.p.task.externalId));
		const parent = known.get(taskKey(u.link.parentExt));
		if (child === undefined || parent === undefined) continue;
		const key = `${u.link.field}:${parent}`;
		const group = groups.get(key) ?? {
			field: u.link.field,
			parent,
			children: [],
		};
		group.children.push(child);
		groups.set(key, group);
		const target = projectIdOf.get(u.p.projectExt);
		if (target) touched.add(target.id);
	}
	for (const g of groups.values())
		await tx
			.update(tasks)
			.set(
				g.field === "parentId" ? { parentId: g.parent } : { epicId: g.parent },
			)
			.where(inArray(tasks.id, g.children));

	for (const u of units)
		if (u.kind === "skip" && result.skipped.length < IMPORT_SKIPPED_MAX)
			result.skipped.push({ ref: u.ref, reason: u.reason });
}

/** The mapped people who may still receive tasks of the new projects (members, not guests, enabled). */
async function validPeople(
	tx: Tx,
	workspaceId: string,
	mapping: ImportMapping,
): Promise<Map<string, string>> {
	if (mapping.people.length === 0) return new Map();
	const ok = await assignableMembers(
		tx,
		workspaceId,
		mapping.people.map((p) => p.memberId),
	);
	return new Map(
		mapping.people
			.filter((p) => ok.has(p.memberId))
			.map((p) => [p.externalId, p.memberId]),
	);
}

/**
 * The members of the workspace who may be assigned in a project open to the
 * whole workspace: enabled, and not guests (unless installation admins).
 * `among` narrows the query.
 */
export async function assignableMembers(
	db: DbOrTx,
	workspaceId: string,
	among?: string[],
): Promise<Map<string, { id: string; name: string; email: string | null }>> {
	const rows = await db
		.select({
			id: users.id,
			name: users.name,
			email: users.email,
			role: memberships.role,
			isInstanceAdmin: users.isInstanceAdmin,
			disabledAt: users.disabledAt,
		})
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(
			among === undefined
				? eq(memberships.workspaceId, workspaceId)
				: and(
						eq(memberships.workspaceId, workspaceId),
						inArray(memberships.userId, among.length > 0 ? among : [""]),
					),
		);
	return new Map(
		rows
			.filter(
				(r) =>
					r.disabledAt === null && (r.role !== "guest" || r.isInstanceAdmin),
			)
			.map((r) => [r.id, { id: r.id, name: r.name, email: r.email }]),
	);
}

function commentRow(
	ctx: Ctx,
	c: ImportComment,
	taskId: string,
	taskCreatedAt: number,
	people: Map<string, string>,
	names: Map<string, string>,
	locale: Locale,
): typeof comments.$inferInsert {
	const authorId =
		c.authorExternalId === null ? undefined : people.get(c.authorExternalId);
	let body = escapeMentions(c.body);
	if (authorId === undefined) {
		const name =
			c.authorName ??
			(c.authorExternalId === null ? null : names.get(c.authorExternalId)) ??
			c.authorExternalId;
		if (name) body = `${wroteLine(name)[locale]}\n\n${body}`;
	}
	return {
		id: newOrderedId(ctx),
		taskId,
		authorId: authorId ?? null,
		body: cut(body, COMMENT_MAX),
		createdAt: instant(c.createdAt) ?? taskCreatedAt,
		editedAt: null,
	};
}

/** The labels a task keeps: trimmed, cut, without repeats, the first 20. */
export function taskLabelNames(task: ImportTask): string[] {
	const out = new Map<string, string>();
	for (const raw of task.labels) {
		const name = cut(raw.trim(), LABEL_NAME_MAX);
		if (name === "") continue;
		const key = name.toLowerCase();
		if (!out.has(key)) out.set(key, name);
		if (out.size >= LABELS_MAX) break;
	}
	return [...out.values()];
}

/** Who wrote a comment whose author is no member: "**Ana** wrote:". */
const wroteLine = (name: string): Text => ({
	es: `**${name}** escribió:`,
	en: `**${name}** wrote:`,
});

export function taskTitle(task: ImportTask, locale: Locale): string {
	const title = task.title.trim();
	return title === "" ? NO_TITLE[locale] : cut(title, TITLE_MAX);
}

export function taskEstimate(task: ImportTask): number | null {
	if (task.estimate === null) return null;
	const n = Math.round(task.estimate);
	return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.abs(n) : null;
}

/** "Imported from Jira: ABC-12". */
const importedFrom = (sourceName: string, task: ImportTask): Text => ({
	es: `Importado de ${sourceName}: ${sourceRef(task)}`,
	en: `Imported from ${sourceName}: ${sourceRef(task)}`,
});

/** "Originally assigned to Ana", for a task whose person is no member. */
const originallyAssignedTo = (name: string): Text => ({
	es: `Asignada originalmente a ${name}`,
	en: `Originally assigned to ${name}`,
});

/** The text as it came, then a line under a rule saying where it came from, in `locale`. */
export function taskDescription(
	task: ImportTask,
	sourceName: string,
	originallyAssigned: string | null,
	locale: Locale,
): string {
	const lines: string[] = [];
	if (originallyAssigned)
		lines.push(originallyAssignedTo(originallyAssigned)[locale]);
	lines.push(importedFrom(sourceName, task)[locale]);
	const footer = lines.join("\n\n");
	const text = escapeMentions(task.description ?? "");
	if (text.trim() === "") return footer;
	return `${cut(text, DESCRIPTION_MAX - RULE.length - footer.length)}${RULE}${footer}`;
}

type TaskWrite = {
	fresh: PlannedTask[];
	known: Map<string, string>;
	mapping: ImportMapping;
	plan: Plan;
	people: Map<string, string>;
	sourceName: string;
	locale: Locale;
	workspaceId: string;
	projectIdOf: Map<string, ImportMapping["projects"][number]>;
	result: ImportResult;
	touched: Set<string>;
	importId: string;
};

async function writeTasks(ctx: Ctx, tx: Tx, w: TaskWrite): Promise<void> {
	const { fresh, known, mapping, plan, people } = w;
	const statusOf = new Map(
		mapping.statuses.map((s) => [
			`${s.projectExternalId}\u0000${s.externalId}`,
			s,
		]),
	);
	const categoryOf = new Map(mapping.statuses.map((s) => [s.id, s.category]));

	// Labels: the workspace's, by name without case; the missing ones made once.
	const existing = await tx
		.select({ id: labels.id, name: labels.name })
		.from(labels)
		.where(eq(labels.workspaceId, w.workspaceId));
	const labelId = new Map(
		existing.map((l) => [l.name.trim().toLowerCase(), l.id]),
	);
	const newLabels: (typeof labels.$inferInsert)[] = [];
	const namesOf = new Map<PlannedTask, string[]>();
	for (const p of fresh) {
		const names = taskLabelNames(p.task);
		namesOf.set(p, names);
		for (const name of names) {
			const key = name.toLowerCase();
			if (labelId.has(key)) continue;
			const id = ctx.newId();
			labelId.set(key, id);
			newLabels.push({
				id,
				workspaceId: w.workspaceId,
				name,
				color:
					COLOR_NAMES[
						(existing.length + newLabels.length) % COLOR_NAMES.length
					] ?? "gray",
				createdAt: ctx.now(),
			});
		}
	}
	await insertInBatches(newLabels, 500, (batch) =>
		tx.insert(labels).values(batch),
	);

	// Numbers and ranks continue after what each project already has.
	const projectIds = [
		...new Set(fresh.flatMap((p) => w.projectIdOf.get(p.projectExt)?.id ?? [])),
	];
	const projectRows = await tx
		.select({ id: projects.id, nextNumber: projects.nextNumber })
		.from(projects)
		.where(inArray(projects.id, projectIds));
	const nextNumber = new Map(projectRows.map((r) => [r.id, r.nextNumber]));
	const ranks = new Map<string, string[]>();
	for (const projectId of nextNumber.keys()) {
		const [last] = await tx
			.select({ rank: tasks.rank })
			.from(tasks)
			.where(eq(tasks.projectId, projectId))
			.orderBy(desc(tasks.rank))
			.limit(1);
		const count = fresh.filter(
			(p) => w.projectIdOf.get(p.projectExt)?.id === projectId,
		).length;
		ranks.set(projectId, generateNKeysBetween(last?.rank ?? null, null, count));
	}

	const taskRows: (typeof tasks.$inferInsert)[] = [];
	const assigneeRows: (typeof taskAssignees.$inferInsert)[] = [];
	const labelRows: (typeof taskLabels.$inferInsert)[] = [];
	const events: { taskId: string; events: EventInput[]; at: number }[] = [];
	const items: (typeof importItems.$inferInsert)[] = [];
	for (const p of fresh) {
		const target = w.projectIdOf.get(p.projectExt);
		const id = known.get(taskKey(p.task.externalId));
		if (!target || id === undefined) continue;
		const number = nextNumber.get(target.id) ?? 1;
		nextNumber.set(target.id, number + 1);
		const rank = ranks.get(target.id)?.shift() ?? "";
		const status =
			statusOf.get(`${p.projectExt}\u0000${p.task.statusExternalId}`)?.id ??
			target.fallbackStatusId;
		const category = categoryOf.get(status) ?? "unstarted";
		const closed = category === "done" || category === "canceled";
		const completedAt = closed
			? (instant(p.task.completedAt) ?? p.createdAt)
			: null;
		const assignee =
			p.task.assigneeExternalId === null
				? undefined
				: people.get(p.task.assigneeExternalId);
		const originally =
			assignee === undefined && p.task.assigneeExternalId !== null
				? (plan.names.get(p.task.assigneeExternalId) ??
					p.task.assigneeExternalId)
				: null;
		const parent = p.link ? known.get(taskKey(p.link.parentExt)) : undefined;
		const title = taskTitle(p.task, w.locale);
		taskRows.push({
			id,
			projectId: target.id,
			number,
			title,
			searchText: normalizeSearch(title),
			description: taskDescription(p.task, w.sourceName, originally, w.locale),
			statusId: status,
			priority: p.task.priority,
			estimate: taskEstimate(p.task),
			startDate: null,
			dueDate: p.task.dueDate,
			parentId: p.link?.field === "parentId" ? (parent ?? null) : null,
			type: p.task.type,
			epicId: p.link?.field === "epicId" ? (parent ?? null) : null,
			cycleId: null,
			milestoneId: null,
			primaryAssigneeId: null,
			rank,
			createdBy: null,
			createdAt: p.createdAt,
			updatedAt: Math.max(p.createdAt, completedAt ?? p.createdAt),
			completedAt,
			deletedAt: null,
		});
		if (assignee !== undefined)
			assigneeRows.push({
				taskId: id,
				userId: assignee,
				createdAt: p.createdAt,
			});
		for (const name of namesOf.get(p) ?? []) {
			const label = labelId.get(name.toLowerCase());
			if (label) labelRows.push({ taskId: id, labelId: label });
		}
		events.push({
			taskId: id,
			events: [{ kind: "created", data: {} }],
			at: p.createdAt,
		});
		items.push({
			importId: w.importId,
			key: taskKey(p.task.externalId),
			internalId: id,
		});
		w.touched.add(target.id);
	}
	await insertInBatches(taskRows, IMPORT_CHUNK_TASKS, (batch) =>
		tx.insert(tasks).values(batch),
	);
	await insertInBatches(assigneeRows, 500, (batch) =>
		tx.insert(taskAssignees).values(batch),
	);
	await insertInBatches(labelRows, 1000, (batch) =>
		tx.insert(taskLabels).values(batch),
	);
	await recordTaskEvents(
		ctx,
		tx,
		{ kind: "system", clientName: w.sourceName },
		events,
		{ webhooks: false, imported: true },
	);
	await insertInBatches(items, 500, (batch) =>
		tx.insert(importItems).values(batch),
	);
	for (const [projectId, next] of nextNumber)
		await tx
			.update(projects)
			.set({ nextNumber: next })
			.where(eq(projects.id, projectId));
	w.result.created += taskRows.length;
}

/** `n` grouped as each language writes it, and whether it is one. */
const counted = (n: number) => ({
	es: formatCount(n, "es"),
	en: formatCount(n, "en"),
	one: n === 1,
});

const ADJUSTMENTS = {
	longTitle: (n: number): Text => {
		const c = counted(n);
		return {
			es: c.one
				? `${c.es} título pasa de 200 caracteres y se recorta.`
				: `${c.es} títulos pasan de 200 caracteres y se recortan.`,
			en: c.one
				? `${c.en} title is over 200 characters and is cut.`
				: `${c.en} titles are over 200 characters and are cut.`,
		};
	},
	noTitle: (n: number): Text => {
		const c = counted(n);
		return {
			es: c.one
				? `${c.es} tarea no tiene título: se importa como «${NO_TITLE.es}».`
				: `${c.es} tareas no tienen título: se importan como «${NO_TITLE.es}».`,
			en: c.one
				? `${c.en} task has no title: it is imported as «${NO_TITLE.en}».`
				: `${c.en} tasks have no title: they are imported as «${NO_TITLE.en}».`,
		};
	},
	longDescription: (n: number): Text => {
		const c = counted(n);
		return {
			es: c.one
				? `${c.es} descripción no cabe en 50.000 caracteres y se recorta.`
				: `${c.es} descripciones no caben en 50.000 caracteres y se recortan.`,
			en: c.one
				? `${c.en} description does not fit in 50,000 characters and is cut.`
				: `${c.en} descriptions do not fit in 50,000 characters and are cut.`,
		};
	},
	manyLabels: (n: number): Text => {
		const c = counted(n);
		return {
			es: c.one
				? `${c.es} tarea tiene más de 20 etiquetas: se importan las 20 primeras.`
				: `${c.es} tareas tienen más de 20 etiquetas: se importan las 20 primeras.`,
			en: c.one
				? `${c.en} task has more than 20 labels: the first 20 are imported.`
				: `${c.en} tasks have more than 20 labels: the first 20 are imported.`,
		};
	},
	longLabel: (n: number): Text => {
		const c = counted(n);
		return {
			es: c.one
				? `${c.es} etiqueta pasa de 40 caracteres y se recorta.`
				: `${c.es} etiquetas pasan de 40 caracteres y se recortan.`,
			en: c.one
				? `${c.en} label is over 40 characters and is cut.`
				: `${c.en} labels are over 40 characters and are cut.`,
		};
	},
	roundedEstimate: (n: number): Text => {
		const c = counted(n);
		return {
			es: c.one
				? `${c.es} estimación no es un número entero y se redondea.`
				: `${c.es} estimaciones no son números enteros y se redondean.`,
			en: c.one
				? `${c.en} estimate is not a whole number and is rounded.`
				: `${c.en} estimates are not whole numbers and are rounded.`,
		};
	},
	estimateOutOfRange: (n: number): Text => {
		const c = counted(n);
		return {
			es: c.one
				? `${c.es} estimación está fuera de 0–100 y se deja vacía.`
				: `${c.es} estimaciones están fuera de 0–100 y se dejan vacías.`,
			en: c.one
				? `${c.en} estimate is outside 0–100 and is left empty.`
				: `${c.en} estimates are outside 0–100 and are left empty.`,
		};
	},
	longComment: (n: number): Text => {
		const c = counted(n);
		return {
			es: c.one
				? `${c.es} comentario pasa de 10.000 caracteres y se recorta.`
				: `${c.es} comentarios pasan de 10.000 caracteres y se recortan.`,
			en: c.one
				? `${c.en} comment is over 10,000 characters and is cut.`
				: `${c.en} comments are over 10,000 characters and are cut.`,
		};
	},
} satisfies Record<string, (n: number) => Text>;

/**
 * What the writer will have to adjust to fit Pulso's limits (C12 e), counted
 * over the whole file for the review step, in both languages. `locale` is the
 * language the import writes in (the footer's length depends on it).
 */
export function adjustmentWarnings(
	bundle: ImportBundle,
	sourceName: string,
	locale: Locale,
): Text[] {
	const counts: Record<keyof typeof ADJUSTMENTS, number> = {
		longTitle: 0,
		noTitle: 0,
		longDescription: 0,
		manyLabels: 0,
		longLabel: 0,
		roundedEstimate: 0,
		estimateOutOfRange: 0,
		longComment: 0,
	};
	const longLabels = new Set<string>();
	for (const project of bundle.projects)
		for (const task of project.tasks) {
			const title = task.title.trim();
			if (title === "") counts.noTitle++;
			else if (title.length > TITLE_MAX) counts.longTitle++;
			const footer = importedFrom(sourceName, task)[locale];
			if (
				task.description !== null &&
				task.description.trim() !== "" &&
				task.description.length + RULE.length + footer.length > DESCRIPTION_MAX
			)
				counts.longDescription++;
			const distinct = new Set(
				task.labels.map((l) => l.trim().toLowerCase()).filter((l) => l !== ""),
			);
			if (distinct.size > LABELS_MAX) counts.manyLabels++;
			for (const label of task.labels)
				if (label.trim().length > LABEL_NAME_MAX)
					longLabels.add(label.trim().toLowerCase());
			if (task.estimate !== null) {
				const n = Math.round(task.estimate);
				if (!Number.isFinite(n) || n < 0 || n > 100)
					counts.estimateOutOfRange++;
				else if (n !== task.estimate) counts.roundedEstimate++;
			}
			for (const c of task.comments)
				if (c.body.length > COMMENT_MAX) counts.longComment++;
		}
	counts.longLabel = longLabels.size;
	return (Object.keys(ADJUSTMENTS) as (keyof typeof ADJUSTMENTS)[])
		.filter((k) => counts[k] > 0)
		.map((k) => ADJUSTMENTS[k](counts[k]));
}
