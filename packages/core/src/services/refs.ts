import { normalizeSearch, PulsoError } from "@cactusdeck/pulso-shared";
import { and, eq } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { labels, memberships, projectKeys, users } from "../db/schema";
import { assertCan, can } from "../policy";
import {
	loadProjectFor,
	loadStatusDTOs,
	type ProjectRow,
	readableProjects,
} from "./projects";
import { loadTaskFor, resolveTask, type TaskRow } from "./taskReads";
import { resolveWorkspace } from "./workspaces";

/** What a failed reference offers instead: at most `REF_VALID_MAX`, each `{ id, name, hint }`. */
export const REF_VALID_MAX = 20;

export interface RefOption {
	id: string;
	name: string;
	hint: string;
}

export interface HumanRefs {
	/** `PUL-12` (current or old key, any case) or a task id. */
	task?: string;
	/** Project key, name or id. */
	project?: string;
	/** Status name (or id) inside the task's project, or the given project. */
	status?: string;
	/** `me`/`yo`, e-mail, name or id. */
	people?: string[];
	/** Label name or id. */
	labels?: string[];
}

export interface Resolved {
	workspaceId: string;
	task?: TaskRow;
	/** The given project, else the task's. */
	project?: ProjectRow;
	statusId?: string;
	people?: string[];
	labels?: string[];
}

type RefField = keyof HumanRefs;

interface Candidate extends RefOption {
	/** Extra exact-match keys (already normalized), tried after id and before name. */
	keys?: string[];
}

/** `a***@x.com` (`***@x.com` when the local part is one character); agents have no e-mail. */
export function maskEmail(email: string | null): string {
	if (email === null) return "agent";
	const at = email.lastIndexOf("@");
	if (at < 1) return "***";
	// Code points, so an emoji is never cut in half.
	const local = [...email.slice(0, at)];
	const shown = local.length > 1 ? local[0] : "";
	return `${shown}***${email.slice(at)}`;
}

function fail(
	field: string,
	message: string,
	options: Candidate[],
	needle: string,
): PulsoError {
	const n = normalizeSearch(needle);
	const sorted = [...options].sort((a, b) => {
		const ai = normalizeSearch(a.name).includes(n) ? 0 : 1;
		const bi = normalizeSearch(b.name).includes(n) ? 0 : 1;
		return ai - bi || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
	});
	return new PulsoError("validation", message, {
		field,
		valid: sorted
			.slice(0, REF_VALID_MAX)
			.map(({ id, name, hint }) => ({ id, name, hint })),
	});
}

/**
 * Picks the one candidate a reference means: id first, then exact keys
 * (e-mail, project key), then the normalized name. Nothing or several
 * matches is a `validation` error listing options.
 */
function pick(
	field: string,
	label: string,
	ref: string,
	options: Candidate[],
	matchPool: Candidate[] = options,
): Candidate {
	const raw = ref.trim();
	const norm = normalizeSearch(raw);
	const tiers: Candidate[][] = [
		matchPool.filter((c) => c.id === raw),
		matchPool.filter((c) => norm !== "" && c.keys?.includes(norm)),
		matchPool.filter((c) => norm !== "" && normalizeSearch(c.name) === norm),
	];
	const found = tiers.find((t) => t.length > 0) ?? [];
	if (found.length === 1 && found[0]) return found[0];
	if (found.length > 1)
		throw fail(
			field,
			`«${raw}» coincide con varias opciones (${label}); indica el id o un dato más preciso`,
			found,
			raw,
		);
	throw fail(field, `No encontramos ${label} «${raw}»`, options, raw);
}

async function resolveProjectRef(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	ref: string,
	field: string,
): Promise<ProjectRow> {
	const [live, archived] = await Promise.all([
		readableProjects(ctx, actor, workspaceId),
		readableProjects(ctx, actor, workspaceId, ctx.db, { archived: true }),
	]);
	const readable = [...live, ...archived];
	const oldKeys = await ctx.db
		.select({ key: projectKeys.key, projectId: projectKeys.projectId })
		.from(projectKeys)
		.where(eq(projectKeys.workspaceId, workspaceId));
	const candidates: (Candidate & { row: ProjectRow })[] = readable.map((p) => ({
		id: p.id,
		name: p.name,
		hint: p.key,
		row: p,
		keys: [
			normalizeSearch(p.key),
			...oldKeys
				.filter((k) => k.projectId === p.id)
				.map((k) => normalizeSearch(k.key)),
		],
	}));
	const hit = pick(field, "el proyecto", ref, candidates);
	const found = candidates.find((c) => c.id === hit.id);
	if (!found) throw new Error("unreachable");
	return found.row;
}

async function resolveStatusRef(
	ctx: Ctx,
	project: ProjectRow,
	ref: string,
	field: string,
): Promise<string> {
	const rows = await loadStatusDTOs(ctx.db, project.id);
	const hit = pick(
		field,
		`el estado en el proyecto ${project.key}`,
		ref,
		rows.map((s) => ({ id: s.id, name: s.name, hint: s.category })),
	);
	return hit.id;
}

async function personCandidates(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
): Promise<Candidate[]> {
	const rows = await ctx.db
		.select({
			id: users.id,
			name: users.name,
			email: users.email,
			disabledAt: users.disabledAt,
		})
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(eq(memberships.workspaceId, workspaceId));
	const sees = await can(ctx, actor, "member.read", {
		type: "workspace",
		workspaceId,
	});
	return rows
		.filter(
			(r) =>
				r.disabledAt === null &&
				(sees || (actor.kind === "user" && r.id === actor.userId)),
		)
		.map((r) => ({
			id: r.id,
			name: r.name,
			hint: maskEmail(r.email),
			keys: r.email === null ? [] : [normalizeSearch(r.email)],
		}));
}

/**
 * Turns the human references an agent writes into ids, with the rights of
 * `actor` (a token's workspace and project list included): nothing outside
 * what the actor reads is resolved, and none of it shows up in `details.valid`.
 * Nothing found or several found: `validation` with `details.field` and
 * `details.valid` (up to 20 `{ id, name, hint }`; e-mails masked).
 * `opts.fields` renames the field reported in errors (e.g. `people` -> `assignees`).
 */
export async function resolveRefs(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	refs: HumanRefs,
	opts: { fields?: Partial<Record<RefField, string>> } = {},
): Promise<Resolved> {
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const f = (k: RefField): string => opts.fields?.[k] ?? k;
	const out: Resolved = { workspaceId: ws.id };

	if (refs.task !== undefined) {
		try {
			const row = await resolveTask(ctx.db, ws.id, refs.task);
			out.task = (
				await loadTaskFor(ctx, actor, row.id, "project.read", ctx.db)
			).task;
		} catch (e) {
			if (e instanceof PulsoError && e.code === "not_found")
				throw new PulsoError(
					"validation",
					`No encontramos la tarea «${refs.task.trim()}»`,
					{ field: f("task"), valid: [] },
				);
			throw e;
		}
	}

	if (refs.project !== undefined) {
		out.project = await resolveProjectRef(
			ctx,
			actor,
			ws.id,
			refs.project,
			f("project"),
		);
		if (out.task && out.task.projectId !== out.project.id)
			throw new PulsoError(
				"validation",
				`La tarea ${refs.task?.trim()} no es del proyecto ${out.project.key}`,
				{ field: f("project"), valid: [] },
			);
	} else if (out.task) {
		out.project = await loadProjectFor(
			ctx,
			actor,
			out.task.projectId,
			"project.read",
		);
	}

	if (refs.status !== undefined) {
		if (!out.project)
			throw new PulsoError(
				"validation",
				"Para resolver un estado indica el proyecto o la tarea",
				{ field: f("status"), valid: [] },
			);
		out.statusId = await resolveStatusRef(
			ctx,
			out.project,
			refs.status,
			f("status"),
		);
	}

	if (refs.people !== undefined) {
		const candidates = await personCandidates(ctx, actor, ws.id);
		const ids: string[] = [];
		for (const ref of refs.people) {
			const wanted = normalizeSearch(ref);
			const id =
				(wanted === "me" || wanted === "yo") && actor.kind === "user"
					? actor.userId
					: null;
			const hit =
				id !== null
					? pick(f("people"), "a la persona", id, candidates)
					: pick(f("people"), "a la persona", ref, candidates);
			if (!ids.includes(hit.id)) ids.push(hit.id);
		}
		out.people = ids;
	}

	if (refs.labels !== undefined) {
		const rows = await ctx.db
			.select({ id: labels.id, name: labels.name, color: labels.color })
			.from(labels)
			.where(and(eq(labels.workspaceId, ws.id)));
		const candidates = rows.map((l) => ({
			id: l.id,
			name: l.name,
			hint: l.color,
		}));
		const ids: string[] = [];
		for (const ref of refs.labels) {
			const hit = pick(f("labels"), "la etiqueta", ref, candidates);
			if (!ids.includes(hit.id)) ids.push(hit.id);
		}
		out.labels = ids;
	}
	return out;
}
