import {
	DEFAULT_APP_NAME,
	DEFAULT_LOCALE,
	DEFAULT_STATUSES,
	generateNKeysBetween,
	IMPORT_ABANDONED_MS,
	IMPORT_JIRA_ENGLISH_REASON,
	IMPORT_LIST_MAX,
	IMPORT_MAX_BYTES,
	IMPORT_READ_DEADLINE_MS,
	IMPORT_SOURCE_NAMES,
	type ImportJobDTO,
	type ImportPreview,
	type ImportResult,
	ImportSource,
	type Locale,
	MAX_STATUSES_PER_PROJECT,
	normalizeEmail,
	OcicatError,
	parseStoredText,
	STATUS_CATEGORIES,
	StartImportInput,
	type StatusCategory,
	storedText,
	type Text,
} from "@ocicat/shared";
import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import type { Actor, ByteStream, Ctx } from "../ctx";
import {
	importJobs,
	projectKeys,
	projects,
	statuses,
	users,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { appNameOf } from "../extensions";
import { readJira } from "../import/jira";
import { readLinear } from "../import/linear";
import type { ImportBundle } from "../import/model";
import { readTrello } from "../import/trello";
import { assertCan, assertNoToken } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import {
	adjustmentWarnings,
	assignableMembers,
	type ImportMapping,
	parseResult,
	removeImportFile,
} from "./importWriter";
import { newOrderedId } from "./orderedId";
import { announce, importEvent, projectEvent } from "./realtime";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

/**
 * Imports (Integrations → Import): an admin of the workspace, with a
 * browser session, uploads an export of Jira, Linear or Trello. The server's
 * runner reads it (`readImportFile`: `ready` with a preview, or `failed`);
 * the admin reviews and starts it (`startImport` creates the projects and
 * their statuses); the runner then writes it piece by piece
 * (`runImportChunk`, in `importWriter.ts`). One import is active (queued or
 * running) per workspace at a time.
 */

// Core has neither DOM nor Node types; every runtime Ocicat targets has this global.
declare const TextDecoder: new () => {
	decode(input?: Uint8Array, options?: { stream?: boolean }): string;
};

type JobRow = typeof importJobs.$inferSelect;

const ACTIVE = ["queued", "running"] as const;
const OPEN = ["uploaded", "ready", "queued", "running"] as const;

const importNotFound = () =>
	new OcicatError("not_found", {
		es: "No encontramos esa importación",
		en: "We could not find that import",
	});
const fileMissing = () =>
	new OcicatError("not_found", {
		es: "No encontramos el archivo de esta importación",
		en: "We could not find this import's file",
	});
const busy = () =>
	new OcicatError("conflict", {
		es: "Ya hay una importación en curso en este espacio; espera a que termine o cancélala",
		en: "An import is already under way in this workspace; wait for it to finish or cancel it",
	});

/** What a failed read says when the reader gave no reason of its own. */
const UNREADABLE_FILE: Text = {
	es: "No se pudo leer el archivo",
	en: "The file could not be read",
};

function parseJson<T>(raw: string | null): T | null {
	if (raw === null) return null;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

/** A stored preview; a warning stored as plain text (older rows) stands for both languages. */
function parsePreview(raw: string | null): ImportPreview | null {
	const preview = parseJson<Omit<ImportPreview, "warnings">>(raw);
	if (!preview) return null;
	const warnings = (preview as { warnings?: unknown }).warnings;
	return {
		...preview,
		warnings: (Array.isArray(warnings) ? warnings : []).flatMap((w) => {
			const text = storedText(w);
			return text ? [text] : [];
		}),
	};
}

export function toImportJobDTO(row: JobRow): ImportJobDTO {
	return {
		id: row.id,
		source: row.source,
		state: row.state,
		fileName: row.fileName,
		total: row.total,
		done: row.done,
		preview: parsePreview(row.preview),
		result: row.result === null ? null : parseResult(row.result),
		error: parseStoredText(row.error),
		createdBy: row.createdBy,
		createdAt: row.createdAt,
		finishedAt: row.finishedAt,
	};
}

/** Importing is administering the workspace: never with a token; a member is refused, an outsider learns nothing. */
async function assertManages(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	db: DbOrTx = ctx.db,
): Promise<void> {
	assertNoToken(actor);
	await assertCan(
		ctx,
		actor,
		"workspace.manage",
		{ type: "workspace", workspaceId },
		db,
	);
}

/** The workspace, once `actor` may import into it (call it before reading an upload). */
export async function assertCanImport(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<{ id: string }> {
	assertNoToken(actor);
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertManages(ctx, actor, ws.id);
	return ws;
}

async function loadManaged(
	ctx: Ctx,
	actor: Actor,
	id: string,
	db: DbOrTx = ctx.db,
): Promise<JobRow> {
	assertNoToken(actor);
	const [row] = await db
		.select()
		.from(importJobs)
		.where(eq(importJobs.id, id))
		.limit(1);
	if (!row) throw importNotFound();
	try {
		await assertManages(ctx, actor, row.workspaceId, db);
	} catch (e) {
		if (e instanceof OcicatError && e.code === "not_found")
			throw importNotFound();
		throw e;
	}
	return row;
}

async function assertNoActive(db: DbOrTx, workspaceId: string): Promise<void> {
	const [active] = await db
		.select({ id: importJobs.id })
		.from(importJobs)
		.where(
			and(
				eq(importJobs.workspaceId, workspaceId),
				inArray(importJobs.state, [...ACTIVE]),
			),
		)
		.limit(1);
	if (active) throw busy();
}

/** The language a person chose, or {@link DEFAULT_LOCALE} for nobody (or one with none). */
async function localeOfUser(
	db: DbOrTx,
	userId: string | null,
): Promise<Locale> {
	if (userId === null) return DEFAULT_LOCALE;
	const [row] = await db
		.select({ locale: users.locale })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	return row?.locale === "es" || row?.locale === "en"
		? row.locale
		: DEFAULT_LOCALE;
}

const NO_FILE_NAME: Text = { es: "importación", en: "import" };

/** The name the admin's file had, only to recognize it in the list ("import" in `locale` when it had none). */
function cleanFileName(raw: string, locale: Locale): string {
	const name = raw
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
		.replace(/[/\\\u0000-\u001f\u007f-\u009f]/g, "")
		.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
		.trim();
	return Array.from(name).slice(0, 200).join("") || NO_FILE_NAME[locale];
}

/**
 * Stores an uploaded export (at most 25 MB, read as it arrives) as a new
 * import, `uploaded` until the runner reads it. An upload or review of the
 * same workspace that was never started is cancelled; an active import
 * makes it a `conflict`.
 */
export async function uploadImport(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	meta: { source: string; fileName: string },
	body: ByteStream,
): Promise<ImportJobDTO> {
	let ws: { id: string };
	let source: ImportSource;
	try {
		ws = await assertCanImport(ctx, actor, wsRef);
		const parsed = ImportSource.safeParse(meta.source);
		if (!parsed.success)
			throw new OcicatError(
				"validation",
				{
					es: "Elige de dónde viene el archivo",
					en: "Choose where the file comes from",
				},
				{ field: "source", valid: ImportSource.options },
			);
		source = parsed.data;
		await assertNoActive(ctx.db, ws.id);
	} catch (e) {
		await body.cancel().catch(() => {});
		throw e;
	}
	const locale = await localeOfUser(
		ctx.db,
		actor.kind === "user" ? actor.userId : null,
	);
	const storageKey = ctx.newId();
	await ctx.files.putStream(storageKey, body, {
		maxBytes: IMPORT_MAX_BYTES,
		deadlineMs: IMPORT_READ_DEADLINE_MS,
	});
	try {
		const { row, dropped } = await runTx(ctx, async (tx) => {
			await assertManages(ctx, actor, ws.id, tx);
			await assertNoActive(tx, ws.id);
			const left = await tx
				.select({ id: importJobs.id, storageKey: importJobs.storageKey })
				.from(importJobs)
				.where(
					and(
						eq(importJobs.workspaceId, ws.id),
						inArray(importJobs.state, ["uploaded", "ready"]),
					),
				);
			const now = ctx.now();
			if (left.length > 0)
				await tx
					.update(importJobs)
					.set({ state: "cancelled", finishedAt: now, storageKey: null })
					.where(
						inArray(
							importJobs.id,
							left.map((j) => j.id),
						),
					);
			const row = {
				// Ordered: the list stays newest first within one millisecond.
				id: newOrderedId(ctx),
				workspaceId: ws.id,
				source,
				state: "uploaded",
				fileName: cleanFileName(meta.fileName, locale),
				storageKey,
				total: 0,
				done: 0,
				cursor: 0,
				preview: null,
				mapping: null,
				result: null,
				error: null,
				createdBy: actor.kind === "user" ? actor.userId : null,
				createdAt: now,
				finishedAt: null,
			} satisfies typeof importJobs.$inferInsert;
			await tx.insert(importJobs).values(row);
			if (actor.kind === "user")
				announce(tx, importEvent(row, ctx), actor.userId);
			return {
				row,
				dropped: left.flatMap((j) => (j.storageKey ? [j.storageKey] : [])),
			};
		});
		for (const key of dropped) await removeImportFile(ctx, key);
		return toImportJobDTO(row);
	} catch (e) {
		await removeImportFile(ctx, storageKey);
		throw e;
	}
}

/** The import's file, decoded as UTF-8 while it is read. */
async function* fileText(body: ByteStream): AsyncIterable<string> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value) yield decoder.decode(value, { stream: true });
		}
		const tail = decoder.decode();
		if (tail) yield tail;
	} finally {
		await reader.cancel().catch(() => {});
	}
}

/** Jira's advice names the app, in both languages: the brand's, when an extension renames it. */
function renamedApp(ctx: Pick<Ctx, "hooks">, e: unknown): unknown {
	const app = appNameOf(ctx);
	if (
		app === DEFAULT_APP_NAME ||
		!(e instanceof OcicatError) ||
		e.details?.reason !== IMPORT_JIRA_ENGLISH_REASON
	)
		return e;
	return new OcicatError(
		e.code,
		{
			es: e.text.es.replace(DEFAULT_APP_NAME, app),
			en: e.text.en.replace(DEFAULT_APP_NAME, app),
		},
		e.details,
	);
}

/**
 * The job's file, read. What the import itself writes into it (a status for
 * tasks with none, the heading of attachment links) is in the language of
 * the person who uploaded it, every time it is read.
 */
async function readBundle(ctx: Ctx, job: JobRow): Promise<ImportBundle> {
	const file = job.storageKey ? await ctx.files.stream(job.storageKey) : null;
	if (!file) throw fileMissing();
	const locale = await localeOfUser(ctx.db, job.createdBy);
	switch (job.source) {
		case "jira":
			return readJira(fileText(file.body), locale).catch((e: unknown) => {
				throw renamedApp(ctx, e);
			});
		case "linear":
			return readLinear(fileText(file.body), locale);
		case "trello":
			return readTrello(fileText(file.body), locale);
	}
}

/** A key free in the workspace: `preferred`, or it numbered (`GEN2`, `GEN3`…). */
function freeKey(preferred: string, taken: ReadonlySet<string>): string {
	if (!taken.has(preferred)) return preferred;
	const base = preferred.replace(/[0-9]+$/, "") || preferred;
	for (let n = 2; ; n++) {
		const suffix = String(n);
		const candidate = base.slice(0, 10 - suffix.length) + suffix;
		if (!taken.has(candidate)) return candidate;
	}
}

async function takenKeys(
	db: DbOrTx,
	workspaceId: string,
): Promise<Set<string>> {
	const rows = await db
		.select({ key: projectKeys.key })
		.from(projectKeys)
		.where(eq(projectKeys.workspaceId, workspaceId));
	return new Set(rows.map((r) => r.key));
}

const sameName = (s: string) => s.trim().toLowerCase();

/** The review the admin starts from: free keys, proposed categories and people, warnings. */
async function buildPreview(
	ctx: Ctx,
	job: JobRow,
	bundle: ImportBundle,
): Promise<ImportPreview> {
	const locale = await localeOfUser(ctx.db, job.createdBy);
	const taken = await takenKeys(ctx.db, job.workspaceId);
	const projectsOut = bundle.projects.map((p) => {
		const key = freeKey(p.suggestedKey, taken);
		taken.add(key);
		return {
			externalId: p.externalId,
			name: p.name,
			key,
			taskCount: p.tasks.length,
		};
	});
	const members = [
		...(await assignableMembers(ctx.db, job.workspaceId)).values(),
	];
	const byEmail = new Map(
		members.flatMap((m) => (m.email ? [[normalizeEmail(m.email), m.id]] : [])),
	);
	const byName = new Map<string, string | null>();
	for (const m of members) {
		const key = sameName(m.name);
		byName.set(key, byName.has(key) ? null : m.id);
	}
	const people = bundle.people.map((person) => ({
		externalId: person.externalId,
		name: person.name,
		email: person.email,
		memberId:
			(person.email ? byEmail.get(normalizeEmail(person.email)) : undefined) ??
			byName.get(sameName(person.name)) ??
			null,
	}));
	return {
		projects: projectsOut,
		statuses: bundle.projects.flatMap((p) =>
			p.statuses.map((s) => ({
				projectExternalId: p.externalId,
				externalId: s.externalId,
				name: s.name,
				category: s.suggestedCategory,
			})),
		),
		people,
		warnings: [
			...bundle.warnings.map((w) => w.text),
			...adjustmentWarnings(bundle, IMPORT_SOURCE_NAMES[job.source], locale),
		],
	};
}

/**
 * The runner's first step for an upload: reads the file and makes the import
 * `ready` with its preview, or `failed` with the reader's message (the file
 * goes). Returns the bundle when it is ready, so the runner may keep it;
 * `null` otherwise (also when the import is no longer `uploaded`).
 */
export async function readImportFile(
	ctx: Ctx,
	jobId: string,
): Promise<ImportBundle | null> {
	const [job] = await ctx.db
		.select()
		.from(importJobs)
		.where(eq(importJobs.id, jobId))
		.limit(1);
	if (job?.state !== "uploaded") return null;
	let bundle: ImportBundle;
	let preview: ImportPreview;
	try {
		bundle = await readBundle(ctx, job);
		preview = await buildPreview(ctx, job, bundle);
	} catch (e) {
		if (!(e instanceof OcicatError))
			ctx.log.warn(
				`[ocicat] import ${job.id} could not be read: ${e instanceof Error ? e.message : String(e)}`,
			);
		await failImport(
			ctx,
			job.id,
			e instanceof OcicatError ? e.text : UNREADABLE_FILE,
			["uploaded"],
		);
		return null;
	}
	const ready = await runTx(ctx, async (tx) => {
		const done = await tx
			.update(importJobs)
			.set({
				state: "ready",
				preview: JSON.stringify(preview),
				total: preview.projects.reduce((n, p) => n + p.taskCount, 0),
			})
			.where(and(eq(importJobs.id, job.id), eq(importJobs.state, "uploaded")))
			.returning({ id: importJobs.id });
		if (done.length > 0 && job.createdBy)
			announce(tx, importEvent(job, ctx), job.createdBy);
		return done.length > 0;
	});
	return ready ? bundle : null;
}

/** A started import's file read again (after a restart, the runner has no copy). */
export async function loadImportBundle(
	ctx: Ctx,
	jobId: string,
): Promise<ImportBundle> {
	const [job] = await ctx.db
		.select()
		.from(importJobs)
		.where(eq(importJobs.id, jobId))
		.limit(1);
	if (!job) throw importNotFound();
	return readBundle(ctx, job);
}

/**
 * Ends an import that has not ended with `message` (shown to the admin, in
 * the language on screen; stored as a JSON `Text`) and drops its file.
 * `states` limits which states it applies to.
 */
export async function failImport(
	ctx: Ctx,
	jobId: string,
	message: Text,
	states: readonly JobRow["state"][] = OPEN,
): Promise<void> {
	const key = await runTx(ctx, async (tx) => {
		const [job] = await tx
			.select()
			.from(importJobs)
			.where(eq(importJobs.id, jobId))
			.limit(1);
		if (!job || !states.includes(job.state)) return null;
		await tx
			.update(importJobs)
			.set({
				state: "failed",
				error: JSON.stringify({
					es: message.es.slice(0, 500),
					en: message.en.slice(0, 500),
				} satisfies Text),
				finishedAt: ctx.now(),
				storageKey: null,
			})
			.where(eq(importJobs.id, jobId));
		if (job.createdBy) announce(tx, importEvent(job, ctx), job.createdBy);
		return job.storageKey;
	});
	if (key) await removeImportFile(ctx, key);
}

/** What the runner should do next: read an upload first (someone waits for the review), else write a piece. */
export async function nextImportWork(
	ctx: Ctx,
): Promise<{ id: string; kind: "read" | "write" } | null> {
	const [upload] = await ctx.db
		.select({ id: importJobs.id })
		.from(importJobs)
		.where(eq(importJobs.state, "uploaded"))
		.orderBy(asc(importJobs.createdAt))
		.limit(1);
	if (upload) return { id: upload.id, kind: "read" };
	const [active] = await ctx.db
		.select({ id: importJobs.id })
		.from(importJobs)
		.where(inArray(importJobs.state, [...ACTIVE]))
		.orderBy(asc(importJobs.createdAt))
		.limit(1);
	return active ? { id: active.id, kind: "write" } : null;
}

/** Whether the import is read and waiting for its review (the runner may keep its file meanwhile). */
export async function isImportReady(ctx: Ctx, jobId: string): Promise<boolean> {
	const [row] = await ctx.db
		.select({ state: importJobs.state })
		.from(importJobs)
		.where(eq(importJobs.id, jobId))
		.limit(1);
	return row?.state === "ready";
}

/** Ocicat's own name for a category missing from the import, in the admin's language. */
function defaultStatus(locale: "es" | "en", category: StatusCategory) {
	const found = DEFAULT_STATUSES[locale].find((s) => s.category === category);
	return found ?? { name: category, category, color: "gray" as const };
}

/**
 * Starts a reviewed import: checks the choices, creates the projects (open to
 * the workspace) with their statuses — the chosen categories, plus Ocicat's own
 * status for each category the source lacks — and queues it for the runner.
 */
export async function startImport(
	ctx: Ctx,
	actor: Actor,
	id: string,
	raw: unknown,
): Promise<ImportJobDTO> {
	await loadManaged(ctx, actor, id);
	const input = parseInput(StartImportInput, raw);
	return runTx(ctx, async (tx) => {
		const job = await loadManaged(ctx, actor, id, tx);
		if (job.state !== "ready")
			throw new OcicatError("conflict", {
				es: "Esta importación ya no se puede empezar",
				en: "This import can no longer be started",
			});
		await assertNoActive(tx, job.workspaceId);
		const preview = parsePreview(job.preview);
		if (!preview)
			throw new OcicatError("conflict", {
				es: "Esta importación no está lista",
				en: "This import is not ready",
			});

		const known = new Map(preview.projects.map((p) => [p.externalId, p]));
		const seen = new Set<string>();
		for (const p of input.projects) {
			if (!known.has(p.externalId) || seen.has(p.externalId))
				throw new OcicatError(
					"validation",
					{
						es: "Ese proyecto no está en el archivo",
						en: "That project is not in the file",
					},
					{ field: "projects", value: p.externalId },
				);
			seen.add(p.externalId);
		}
		const keys = input.projects.map((p) => p.key);
		const repeated = keys.find((k, i) => keys.indexOf(k) !== i);
		if (repeated !== undefined)
			throw new OcicatError(
				"validation",
				{
					es: `La clave ${repeated} está repetida: cada proyecto necesita la suya`,
					en: `The key ${repeated} is repeated: each project needs its own`,
				},
				{ field: "key", value: repeated },
			);
		const taken = await takenKeys(tx, job.workspaceId);
		for (const key of keys)
			if (taken.has(key))
				throw new OcicatError(
					"conflict",
					{ es: "Esa clave ya está en uso", en: "That key is already in use" },
					{
						field: "key",
						value: key,
						suggestion: freeKey(key, new Set([...taken, ...keys])),
					},
				);

		const previewPeople = new Set(preview.people.map((p) => p.externalId));
		const wanted = input.people.flatMap((p) =>
			p.memberId === null ? [] : [p.memberId],
		);
		const assignable = await assignableMembers(tx, job.workspaceId, wanted);
		for (const p of input.people)
			if (
				!previewPeople.has(p.externalId) ||
				(p.memberId !== null && !assignable.has(p.memberId))
			)
				throw new OcicatError(
					"validation",
					{
						es: "Esa persona no puede recibir tareas en este espacio",
						en: "That person cannot be given tasks in this workspace",
					},
					{ field: "people", value: p.externalId },
				);

		const statusKey = (p: string, s: string) => `${p}\u0000${s}`;
		const chosen = new Map(
			input.statuses.map((s) => [
				statusKey(s.projectExternalId, s.externalId),
				s.category,
			]),
		);
		for (const s of input.statuses)
			if (
				!preview.statuses.some(
					(x) =>
						x.projectExternalId === s.projectExternalId &&
						x.externalId === s.externalId,
				)
			)
				throw new OcicatError(
					"validation",
					{
						es: "Ese estado no está en el archivo",
						en: "That status is not in the file",
					},
					{ field: "statuses", value: s.externalId },
				);

		const locale = await localeOfUser(
			tx,
			actor.kind === "user" ? actor.userId : null,
		);

		const now = ctx.now();
		const mapping: ImportMapping = {
			startedAt: now,
			locale,
			projects: [],
			statuses: [],
			people: input.people.flatMap((p) =>
				p.memberId === null
					? []
					: [{ externalId: p.externalId, memberId: p.memberId }],
			),
		};
		const result: ImportResult = {
			projects: [],
			created: 0,
			comments: 0,
			skipped: [],
		};
		const announced: { id: string; workspaceId: string }[] = [];
		let total = 0;
		for (const target of input.projects) {
			const proposal = known.get(target.externalId);
			total += proposal?.taskCount ?? 0;
			const projectId = ctx.newId();
			await tx.insert(projects).values({
				id: projectId,
				workspaceId: job.workspaceId,
				key: target.key,
				name: target.name,
				description: "",
				color: "green",
				icon: "box",
				visibility: "workspace",
				nextNumber: 1,
				createdBy: actor.kind === "user" ? actor.userId : null,
				createdAt: now,
				archivedAt: null,
				agentInstructions: "",
				cyclesEnabled: false,
				cycleWeeks: 2,
				background: null,
			});
			await tx.insert(projectKeys).values({
				workspaceId: job.workspaceId,
				key: target.key,
				projectId,
				createdAt: now,
			});
			const made = projectStatuses(
				preview.statuses.filter(
					(s) => s.projectExternalId === target.externalId,
				),
				(s) =>
					chosen.get(statusKey(target.externalId, s.externalId)) ?? s.category,
				locale,
			);
			const positions = generateNKeysBetween(null, null, made.rows.length);
			const ids = made.rows.map(() => ctx.newId());
			await tx.insert(statuses).values(
				made.rows.map((s, i) => ({
					id: ids[i] ?? "",
					projectId,
					name: s.name,
					category: s.category,
					color: defaultStatus(locale, s.category).color,
					position: positions[i] ?? "",
					createdAt: now,
				})),
			);
			for (const [externalId, index] of made.bySource) {
				const statusId = ids[index] ?? "";
				mapping.statuses.push({
					projectExternalId: target.externalId,
					externalId,
					id: statusId,
					category: made.rows[index]?.category ?? "unstarted",
				});
			}
			const fallback = made.rows.findIndex((s) => s.category === "unstarted");
			mapping.projects.push({
				externalId: target.externalId,
				id: projectId,
				key: target.key,
				name: target.name,
				fallbackStatusId: ids[fallback] ?? "",
			});
			result.projects.push({
				id: projectId,
				key: target.key,
				name: target.name,
			});
			announced.push({ id: projectId, workspaceId: job.workspaceId });
		}
		await tx
			.update(importJobs)
			.set({
				state: "queued",
				mapping: JSON.stringify(mapping),
				result: JSON.stringify(result),
				total,
				done: 0,
				cursor: 0,
			})
			.where(eq(importJobs.id, job.id));
		for (const p of announced)
			announce(tx, projectEvent("created", p, actor, ctx));
		if (actor.kind === "user")
			announce(tx, importEvent(job, ctx), actor.userId);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "import.started",
			workspaceId: job.workspaceId,
			projectId: null,
			targetId: job.id,
			data: {
				source: job.source,
				projects: announced.length,
				tasks: total,
			},
		});
		const [row] = await tx
			.select()
			.from(importJobs)
			.where(eq(importJobs.id, job.id));
		if (!row) throw importNotFound();
		return toImportJobDTO(row);
	});
}

/**
 * The statuses of one new project, in board order (by category, then as in
 * the source), at most `MAX_STATUSES_PER_PROJECT`, with names unique without
 * case and every category present (Ocicat's own status fills a missing one).
 * `bySource` says which row each source status became: one over the limit,
 * or a repeated name, joins the first of its category.
 */
function projectStatuses(
	source: { externalId: string; name: string; category: StatusCategory }[],
	categoryOf: (s: {
		externalId: string;
		category: StatusCategory;
	}) => StatusCategory,
	locale: "es" | "en",
): {
	rows: { name: string; category: StatusCategory }[];
	bySource: Map<string, number>;
} {
	const rows: { name: string; category: StatusCategory }[] = [];
	const bySource = new Map<string, number>();
	const used = new Set<string>();
	const unique = (name: string) => {
		let out = name;
		for (let n = 2; used.has(out.toLowerCase()); n++)
			out = `${name.slice(0, 40 - String(n).length - 1).trim()} ${n}`;
		used.add(out.toLowerCase());
		return out;
	};
	const wanted = source.map((s) => ({ ...s, category: categoryOf(s) }));
	STATUS_CATEGORIES.forEach((category, index) => {
		const own = wanted.filter((s) => s.category === category);
		const fallback = defaultStatus(locale, category).name;
		if (own.length === 0) {
			rows.push({ name: unique(fallback), category });
			return;
		}
		// Each category after this one still needs a row of its own.
		const later = STATUS_CATEGORIES.length - index - 1;
		const first = rows.length;
		for (const s of own) {
			const name = s.name.trim().slice(0, 40).trim() || fallback;
			const same = rows.findIndex(
				(r) =>
					r.category === category &&
					r.name.toLowerCase() === name.toLowerCase(),
			);
			if (same >= 0) bySource.set(s.externalId, same);
			else if (
				rows.length > first &&
				rows.length + later >= MAX_STATUSES_PER_PROJECT
			)
				bySource.set(s.externalId, first);
			else {
				bySource.set(s.externalId, rows.length);
				rows.push({ name: unique(name), category });
			}
		}
	});
	return { rows, bySource };
}

/** Cancels an import that has not ended; what it wrote stays (and can be archived). */
export async function cancelImport(
	ctx: Ctx,
	actor: Actor,
	id: string,
): Promise<ImportJobDTO> {
	await loadManaged(ctx, actor, id);
	const { row, key } = await runTx(ctx, async (tx) => {
		const job = await loadManaged(ctx, actor, id, tx);
		if (!(OPEN as readonly string[]).includes(job.state))
			throw new OcicatError("conflict", {
				es: "Esta importación ya terminó",
				en: "This import has already ended",
			});
		const finishedAt = ctx.now();
		await tx
			.update(importJobs)
			.set({ state: "cancelled", finishedAt, storageKey: null })
			.where(eq(importJobs.id, job.id));
		if (actor.kind === "user")
			announce(tx, importEvent(job, ctx), actor.userId);
		return {
			row: {
				...job,
				state: "cancelled" as const,
				finishedAt,
				storageKey: null,
			},
			key: job.storageKey,
		};
	});
	if (key) await removeImportFile(ctx, key);
	return toImportJobDTO(row);
}

export async function getImport(
	ctx: Ctx,
	actor: Actor,
	id: string,
): Promise<ImportJobDTO> {
	return toImportJobDTO(await loadManaged(ctx, actor, id));
}

/** The workspace's last imports, newest first. */
export async function listImports(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<ImportJobDTO[]> {
	const ws = await assertCanImport(ctx, actor, wsRef);
	const rows = await ctx.db
		.select()
		.from(importJobs)
		.where(eq(importJobs.workspaceId, ws.id))
		.orderBy(desc(importJobs.createdAt), desc(importJobs.id))
		.limit(IMPORT_LIST_MAX);
	return rows.map(toImportJobDTO);
}

/**
 * Drops, with their files, the uploads and reviews nobody started within a
 * day. Started imports stay. Returns how many went.
 */
export async function purgeAbandonedImports(ctx: Ctx): Promise<number> {
	const cutoff = ctx.now() - IMPORT_ABANDONED_MS;
	const gone = await runTx(ctx, async (tx) =>
		tx
			.delete(importJobs)
			.where(
				and(
					inArray(importJobs.state, ["uploaded", "ready"]),
					lt(importJobs.createdAt, cutoff),
				),
			)
			.returning({ storageKey: importJobs.storageKey }),
	);
	for (const { storageKey } of gone)
		if (storageKey) await removeImportFile(ctx, storageKey);
	return gone.length;
}
