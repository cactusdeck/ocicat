import {
	type CreateViewInput,
	CreateViewInput as CreateViewInputSchema,
	EMPTY_FILTER,
	OcicatError,
	type UpdateViewInput,
	UpdateViewInput as UpdateViewInputSchema,
	ViewConfig,
	type ViewDTO,
} from "@ocicat/shared";
import { and, count, eq, isNull, or } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { views } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import {
	assertCan,
	assertTokenMayWrite,
	can,
	projectNotFound,
} from "../policy";
import { canSeeMilestones } from "./milestoneAccess";
import { loadProjectFor, type ProjectRow, projectResource } from "./projects";
import { announce, groupEvent } from "./realtime";
import { requireUser } from "./users";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

type ViewRow = typeof views.$inferSelect;

const MAX_PER_SCOPE = 100;

const viewNotFound = () =>
	new OcicatError("not_found", {
		es: "No encontramos esa vista",
		en: "We could not find that view",
	});

const userIdOf = (actor: Actor) =>
	actor.kind === "user" ? actor.userId : null;

/** The config a view falls back to when the stored one no longer parses. */
function defaultConfig(projectId: string | null): ViewConfig {
	return {
		layout: "list",
		filter: EMPTY_FILTER,
		sort: { field: "rank", dir: "asc" },
		groupBy: projectId === null ? "project" : "status",
	};
}

function readConfig(row: ViewRow): { config: ViewConfig; broken: boolean } {
	try {
		const parsed = ViewConfig.safeParse(JSON.parse(row.config));
		if (parsed.success) return { config: parsed.data, broken: false };
	} catch {
		// Falls through to the default config.
	}
	return { config: defaultConfig(row.projectId), broken: true };
}

/** Whoever does not see milestones (guests) gets shared views without their filters and grouping. */
function withoutMilestones(
	read: { config: ViewConfig; broken: boolean },
	showMilestone: boolean,
): { config: ViewConfig; broken: boolean } {
	if (showMilestone) return read;
	const { config } = read;
	return {
		...read,
		config: {
			...config,
			filter: {
				...config.filter,
				conditions: config.filter.conditions.filter(
					(c) => c.field !== "milestone",
				),
			},
			groupBy: config.groupBy === "milestone" ? "none" : config.groupBy,
		},
	};
}

function toViewDTO(
	row: ViewRow,
	actor: Actor,
	canManage: boolean,
	/** Whether the actor may share in the view's scope (`canShare`). */
	canShareHere: boolean,
	project: ProjectRow | null,
	showMilestone: boolean,
): ViewDTO {
	const mine = row.ownerId !== null && row.ownerId === userIdOf(actor);
	return {
		id: row.id,
		workspaceId: row.workspaceId,
		projectId: row.projectId,
		ownerId: row.ownerId,
		name: row.name,
		shared: row.shared,
		...withoutMilestones(readConfig(row), showMilestone),
		mine,
		// An archived project's views are frozen: editing them is a conflict. A
		// shared view is its owner's to edit only while they may still share there.
		canEdit:
			project?.archivedAt == null &&
			(row.shared ? canManage || (mine && canShareHere) : mine),
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

/**
 * Checks that the actor can read the scope (`project.read` of the project, or
 * `workspace.read`) and that the project belongs to the workspace. Returns
 * the project, or null for a workspace view. Hidden scopes are `not_found`.
 */
async function loadScope(
	ctx: Ctx,
	actor: Actor,
	db: DbOrTx,
	workspaceId: string,
	projectId: string | null,
): Promise<ProjectRow | null> {
	if (projectId === null) {
		await assertCan(
			ctx,
			actor,
			"workspace.read",
			{ type: "workspace", workspaceId },
			db,
		);
		return null;
	}
	const project = await loadProjectFor(
		ctx,
		actor,
		projectId,
		"project.read",
		db,
	);
	if (project.workspaceId !== workspaceId) throw projectNotFound();
	return project;
}

const scopeResource = (workspaceId: string, project: ProjectRow | null) =>
	project
		? projectResource(project)
		: ({ type: "workspace", workspaceId } as const);

/** Sharing: `project.write` on a project, `project.create` on the workspace (never a guest). */
const canShare = (
	ctx: Ctx,
	actor: Actor,
	db: DbOrTx,
	workspaceId: string,
	project: ProjectRow | null,
) =>
	can(
		ctx,
		actor,
		project ? "project.write" : "project.create",
		scopeResource(workspaceId, project),
		db,
	);

/** Editing or deleting somebody else's shared view. */
const canManageShared = (
	ctx: Ctx,
	actor: Actor,
	db: DbOrTx,
	workspaceId: string,
	project: ProjectRow | null,
) =>
	can(
		ctx,
		actor,
		project ? "project.manage" : "workspace.manage",
		scopeResource(workspaceId, project),
		db,
	);

const forbidden = () =>
	new OcicatError("forbidden", {
		es: "No tienes permiso para hacer esto",
		en: "You don't have permission to do this",
	});

const archived = () =>
	new OcicatError("conflict", {
		es: "El proyecto está archivado",
		en: "The project is archived",
	});

const inScope = (workspaceId: string, projectId: string | null) =>
	and(
		eq(views.workspaceId, workspaceId),
		projectId === null
			? isNull(views.projectId)
			: eq(views.projectId, projectId),
	);

async function assertRoomForShared(
	db: DbOrTx,
	workspaceId: string,
	projectId: string | null,
) {
	const [row] = await db
		.select({ n: count() })
		.from(views)
		.where(and(inScope(workspaceId, projectId), eq(views.shared, true)));
	if ((row?.n ?? 0) >= MAX_PER_SCOPE)
		throw new OcicatError("conflict", {
			es: `Se alcanzó el máximo de ${MAX_PER_SCOPE} vistas compartidas en este ámbito`,
			en: `The limit of ${MAX_PER_SCOPE} shared views here has been reached`,
		});
}

async function assertRoomForPersonal(
	db: DbOrTx,
	workspaceId: string,
	projectId: string | null,
	ownerId: string,
) {
	const [row] = await db
		.select({ n: count() })
		.from(views)
		.where(
			and(
				inScope(workspaceId, projectId),
				eq(views.shared, false),
				eq(views.ownerId, ownerId),
			),
		);
	if ((row?.n ?? 0) >= MAX_PER_SCOPE)
		throw new OcicatError("conflict", {
			es: `Se alcanzó el máximo de ${MAX_PER_SCOPE} vistas personales en este ámbito`,
			en: `The limit of ${MAX_PER_SCOPE} personal views here has been reached`,
		});
}

/**
 * Loads a view the actor may at least see. Hidden scope, unknown id, somebody
 * else's personal view and a personal view with no owner are all the same
 * `not_found`.
 */
async function loadViewFor(ctx: Ctx, actor: Actor, id: string, db: DbOrTx) {
	const [row] = await db.select().from(views).where(eq(views.id, id)).limit(1);
	if (!row) throw viewNotFound();
	let project: ProjectRow | null;
	try {
		project = await loadScope(ctx, actor, db, row.workspaceId, row.projectId);
	} catch (e) {
		if (e instanceof OcicatError && e.code === "not_found")
			throw viewNotFound();
		throw e;
	}
	const isOwner = row.ownerId !== null && row.ownerId === userIdOf(actor);
	if (!row.shared && !isOwner) throw viewNotFound();
	return { row, project, isOwner };
}

export async function listViews(
	ctx: Ctx,
	actor: Actor,
	scope: { workspaceId: string; projectId: string | null },
): Promise<ViewDTO[]> {
	const ws = await resolveWorkspace(ctx.db, scope.workspaceId);
	const project = await loadScope(ctx, actor, ctx.db, ws.id, scope.projectId);
	const userId = userIdOf(actor);
	const rows = await ctx.db
		.select()
		.from(views)
		.where(
			and(
				inScope(ws.id, scope.projectId),
				userId === null
					? eq(views.shared, true)
					: or(eq(views.shared, true), eq(views.ownerId, userId)),
			),
		);
	const manage = await canManageShared(ctx, actor, ctx.db, ws.id, project);
	const share = await canShare(ctx, actor, ctx.db, ws.id, project);
	const showMilestone = await canSeeMilestones(ctx, actor, ws.id);
	return rows
		.sort(
			(a, b) =>
				Number(b.shared) - Number(a.shared) ||
				a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
				a.id.localeCompare(b.id),
		)
		.map((r) => toViewDTO(r, actor, manage, share, project, showMilestone));
}

/**
 * Shared views are the workspace's business; personal ones are announced only
 * to their owner (never to the workspace, which would reveal they exist). A
 * view that changes sharing was visible on both sides, so it goes both ways.
 */
function announceView(
	tx: Tx,
	ctx: Ctx,
	actor: Actor,
	row: Pick<ViewRow, "workspaceId" | "projectId" | "ownerId">,
	wasShared: boolean,
	isShared: boolean,
) {
	const event = groupEvent("views", row.workspaceId, row.projectId, actor, ctx);
	if (wasShared || isShared) announce(tx, event);
	if ((!wasShared || !isShared) && row.ownerId !== null)
		announce(tx, event, row.ownerId);
}

export async function createView(
	ctx: Ctx,
	actor: Actor,
	input: CreateViewInput,
): Promise<ViewDTO> {
	const data = parseInput(CreateViewInputSchema, input);
	return runTx(ctx, async (tx) => {
		const user = await requireUser(tx, actor);
		const ws = await resolveWorkspace(tx, data.workspaceId);
		const project = await loadScope(ctx, actor, tx, ws.id, data.projectId);
		assertTokenMayWrite(actor, { workspaceWide: data.projectId === null });
		if (data.shared && !(await canShare(ctx, actor, tx, ws.id, project)))
			throw forbidden();
		if (project?.archivedAt != null) throw archived();
		if (data.shared) await assertRoomForShared(tx, ws.id, data.projectId);
		else await assertRoomForPersonal(tx, ws.id, data.projectId, user.id);
		const now = ctx.now();
		const row: ViewRow = {
			id: ctx.newId(),
			workspaceId: ws.id,
			projectId: data.projectId,
			ownerId: user.id,
			name: data.name,
			shared: data.shared,
			config: JSON.stringify(data.config),
			createdAt: now,
			updatedAt: now,
		};
		await tx.insert(views).values(row);
		announceView(tx, ctx, actor, row, row.shared, row.shared);
		return toViewDTO(
			row,
			actor,
			true,
			true,
			project,
			await canSeeMilestones(ctx, actor, ws.id, tx),
		);
	});
}

export async function updateView(
	ctx: Ctx,
	actor: Actor,
	id: string,
	patch: UpdateViewInput,
): Promise<ViewDTO> {
	const data = parseInput(UpdateViewInputSchema, patch);
	return runTx(ctx, async (tx) => {
		const { row, project, isOwner } = await loadViewFor(ctx, actor, id, tx);
		assertTokenMayWrite(actor, { workspaceWide: row.projectId === null });
		const manage = await canManageShared(
			ctx,
			actor,
			tx,
			row.workspaceId,
			project,
		);
		if (row.shared && !isOwner && !manage) throw forbidden();
		const sharing = data.shared === true && !row.shared;
		const unsharing = data.shared === false && row.shared;
		if (unsharing && !isOwner) throw forbidden();
		const share = await canShare(ctx, actor, tx, row.workspaceId, project);
		if (sharing && !share) throw forbidden();
		// A view that stays shared: its owner edits it only while they may still
		// share in its scope (un-sharing it stays theirs); managers always do.
		if (row.shared && !unsharing && !manage && !share) throw forbidden();
		if (project?.archivedAt != null) throw archived();
		if (sharing) await assertRoomForShared(tx, row.workspaceId, row.projectId);
		if (unsharing && row.ownerId !== null)
			await assertRoomForPersonal(
				tx,
				row.workspaceId,
				row.projectId,
				row.ownerId,
			);
		const next: ViewRow = {
			...row,
			name: data.name ?? row.name,
			shared: data.shared ?? row.shared,
			config: data.config ? JSON.stringify(data.config) : row.config,
			updatedAt: ctx.now(),
		};
		await tx
			.update(views)
			.set({
				name: next.name,
				shared: next.shared,
				config: next.config,
				updatedAt: next.updatedAt,
			})
			.where(eq(views.id, id));
		announceView(tx, ctx, actor, row, row.shared, next.shared);
		return toViewDTO(
			next,
			actor,
			manage,
			share,
			project,
			await canSeeMilestones(ctx, actor, row.workspaceId, tx),
		);
	});
}

export async function deleteView(
	ctx: Ctx,
	actor: Actor,
	id: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const { row, project, isOwner } = await loadViewFor(ctx, actor, id, tx);
		assertTokenMayWrite(actor, { workspaceWide: row.projectId === null });
		if (
			row.shared &&
			!isOwner &&
			!(await canManageShared(ctx, actor, tx, row.workspaceId, project))
		)
			throw forbidden();
		await tx.delete(views).where(eq(views.id, id));
		announceView(tx, ctx, actor, row, row.shared, row.shared);
	});
}
