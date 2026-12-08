import {
	type CreateProjectInput,
	CreateProjectInput as CreateProjectInputSchema,
	CYCLE_WEEKS_DEFAULT,
	DEFAULT_LOCALE,
	DEFAULT_STATUSES,
	generateNKeysBetween,
	type Locale,
	type ProjectAccessDTO,
	type ProjectDetailDTO,
	type ProjectDTO,
	PulsoError,
	type SetProjectAccessInput,
	SetProjectAccessInput as SetProjectAccessInputSchema,
	type StatusDTO,
	suggestProjectKey,
	type UpdateProjectInput,
	UpdateProjectInput as UpdateProjectInputSchema,
} from "@cactusdeck/pulso-shared";
import { and, asc, count, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Action, Actor, Ctx, Resource } from "../ctx";
import { isUniqueViolation } from "../db/errors";
import {
	boardBackgrounds,
	memberships,
	projectKeys,
	projectMembers,
	projects,
	projectTeams,
	statuses,
	subscriptions,
	tasks,
	teamMembers,
	teams,
	users,
} from "../db/schema";
import { runTx, savepoint } from "../db/tx";
import type { DbOrTx } from "../db/types";
import {
	type AccessMemos,
	assertCan,
	can,
	createAccessMemo,
	projectNotFound,
} from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { toBackgroundDTO, toProjectDTO } from "./mappers";
import { announce, groupEvent, projectEvent } from "./realtime";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

export { projectNotFound };

export type ProjectRow = typeof projects.$inferSelect;

export const projectResource = (p: ProjectRow): Resource => ({
	type: "project",
	workspaceId: p.workspaceId,
	projectId: p.id,
});

/**
 * Finds a project of the workspace by id, then by current or previous key
 * (case-insensitive). Checks no permission: callers must follow with
 * `assertCan(project.read)`, which answers `not_found` for hidden projects.
 */
export async function resolveProject(
	db: DbOrTx,
	workspaceId: string,
	ref: string,
): Promise<ProjectRow> {
	const [byId] = await db
		.select()
		.from(projects)
		.where(and(eq(projects.id, ref), eq(projects.workspaceId, workspaceId)))
		.limit(1);
	if (byId) return byId;
	const [byKey] = await db
		.select({ project: projects })
		.from(projectKeys)
		.innerJoin(projects, eq(projects.id, projectKeys.projectId))
		.where(
			and(
				eq(projectKeys.workspaceId, workspaceId),
				eq(projectKeys.key, ref.trim().toUpperCase()),
			),
		)
		.limit(1);
	if (byKey) return byKey.project;
	throw projectNotFound();
}

/**
 * Loads a project and checks `action` on it. Unknown and invisible projects
 * are the same `not_found`; an archived project only allows reading unless
 * `allowArchived` (restoring it, reading its access list).
 */
export async function loadProjectFor(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	action: Action,
	db: DbOrTx = ctx.db,
	opts: {
		allowArchived?: boolean;
		/** The actor's access facts for the call (same actor and `db`): saves the permission reads. */
		memos?: AccessMemos;
	} = {},
): Promise<ProjectRow> {
	const [project] = await db
		.select()
		.from(projects)
		.where(eq(projects.id, projectId))
		.limit(1);
	if (!project) throw projectNotFound();
	await assertCan(
		ctx,
		actor,
		action,
		projectResource(project),
		db,
		opts.memos?.(project.workspaceId),
	);
	if (
		project.archivedAt !== null &&
		action !== "project.read" &&
		!opts.allowArchived
	)
		throw new PulsoError("conflict", {
			es: "El proyecto está archivado",
			en: "The project is archived",
		});
	return project;
}

async function takenKeys(db: DbOrTx, workspaceId: string): Promise<string[]> {
	const rows = await db
		.select({ key: projectKeys.key })
		.from(projectKeys)
		.where(eq(projectKeys.workspaceId, workspaceId));
	return rows.map((r) => r.key);
}

function keyConflict(key: string, taken: readonly string[]): PulsoError {
	const base = key.replace(/[0-9]+$/, "") || key;
	const used = new Set(taken);
	let suggestion = base;
	for (let n = 2; used.has(suggestion) || suggestion === key; n++) {
		const suffix = String(n);
		suggestion = base.slice(0, 10 - suffix.length) + suffix;
	}
	return new PulsoError(
		"conflict",
		{ es: "Esa clave ya está en uso", en: "That key is already in use" },
		{
			field: "key",
			suggestion,
		},
	);
}

/**
 * Checks the ids of an access list; returns them without duplicates. People
 * in `alreadyGranted` may stay even if disabled since; only additions must be
 * active members of the workspace.
 */
async function validateAccess(
	db: DbOrTx,
	workspaceId: string,
	input: { teamIds: string[]; memberIds: string[] },
	alreadyGranted: readonly string[] = [],
) {
	const teamIds = [...new Set(input.teamIds)];
	const memberIds = [...new Set(input.memberIds)];
	if (teamIds.length > 0) {
		const found = await db
			.select({ id: teams.id })
			.from(teams)
			.where(
				and(eq(teams.workspaceId, workspaceId), inArray(teams.id, teamIds)),
			);
		if (found.length !== teamIds.length)
			throw new PulsoError(
				"validation",
				{
					es: "Alguno de los equipos no pertenece a este espacio",
					en: "One of the teams does not belong to this workspace",
				},
				{ field: "teamIds" },
			);
	}
	const added = memberIds.filter((id) => !alreadyGranted.includes(id));
	if (added.length > 0) {
		const found = await db
			.select({ id: users.id })
			.from(memberships)
			.innerJoin(users, eq(users.id, memberships.userId))
			.where(
				and(
					eq(memberships.workspaceId, workspaceId),
					inArray(memberships.userId, added),
					isNull(users.disabledAt),
				),
			);
		if (found.length !== added.length)
			throw new PulsoError(
				"validation",
				{
					es: "Alguna de las personas no está activa en este espacio",
					en: "One of the people is not active in this workspace",
				},
				{ field: "memberIds" },
			);
	}
	return { teamIds, memberIds };
}

/**
 * Nobody locks themselves out of their own project: when `visibility` is
 * restricted and neither their role nor a listed team keeps `userId` in,
 * they are added to the direct grants.
 */
async function keepActorInside(
	db: DbOrTx,
	userId: string,
	who: { isInstanceAdmin: boolean; role: string | null },
	visibility: string,
	access: { teamIds: string[]; memberIds: string[] },
) {
	if (
		visibility !== "restricted" ||
		who.isInstanceAdmin ||
		who.role === "admin" ||
		access.memberIds.includes(userId)
	)
		return;
	const viaTeam =
		access.teamIds.length > 0 &&
		(
			await db
				.select({ teamId: teamMembers.teamId })
				.from(teamMembers)
				.where(
					and(
						eq(teamMembers.userId, userId),
						inArray(teamMembers.teamId, access.teamIds),
					),
				)
				.limit(1)
		).length > 0;
	if (!viaTeam) access.memberIds.push(userId);
}

async function replaceAccess(
	db: DbOrTx,
	projectId: string,
	access: { teamIds: string[]; memberIds: string[] },
	now: number,
) {
	await db.delete(projectTeams).where(eq(projectTeams.projectId, projectId));
	await db
		.delete(projectMembers)
		.where(eq(projectMembers.projectId, projectId));
	if (access.teamIds.length > 0)
		await db
			.insert(projectTeams)
			.values(access.teamIds.map((teamId) => ({ projectId, teamId })));
	if (access.memberIds.length > 0)
		await db.insert(projectMembers).values(
			access.memberIds.map((userId) => ({
				projectId,
				userId,
				createdAt: now,
			})),
		);
}

export async function loadStatusDTOs(
	db: DbOrTx,
	projectId: string,
): Promise<StatusDTO[]> {
	const rows = await db
		.select()
		.from(statuses)
		.where(eq(statuses.projectId, projectId))
		.orderBy(asc(statuses.position));
	const counts = await db
		.select({ statusId: tasks.statusId, n: count() })
		.from(tasks)
		.where(and(eq(tasks.projectId, projectId), isNull(tasks.deletedAt)))
		.groupBy(tasks.statusId);
	const byStatus = new Map(counts.map((c) => [c.statusId, c.n]));
	return rows.map((s) => ({
		id: s.id,
		projectId: s.projectId,
		name: s.name,
		category: s.category as StatusDTO["category"],
		color: s.color as StatusDTO["color"],
		position: s.position,
		taskCount: byStatus.get(s.id) ?? 0,
		wipLimit: s.wipLimit,
	}));
}

/** The detail of a project as `getProject` shows it to `viewer` (the caller already checked access). */
export async function toProjectDetail(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	viewer: Actor,
): Promise<ProjectDetailDTO> {
	return {
		...toProjectDTO(project),
		statuses: await loadStatusDTOs(db, project.id),
		agentInstructions: project.agentInstructions,
		cyclesEnabled: project.cyclesEnabled,
		cycleWeeks: project.cycleWeeks,
		background: toBackgroundDTO(project.id, project.background),
		following: await followsProject(db, viewer, project.id),
		...(await viewerRights(ctx, db, project, viewer)),
	};
}

/**
 * What `viewer` may do in the project besides reading it, by `can` (extension policies
 * included), with one access memo for the four checks. It does not look at the archive.
 */
async function viewerRights(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	viewer: Actor,
): Promise<Pick<ProjectDetailDTO, "canShare" | "rights">> {
	const memo = createAccessMemo(ctx, viewer, project.workspaceId, db);
	const resource = projectResource(project);
	const may = (action: Action) => can(ctx, viewer, action, resource, db, memo);
	return {
		canShare: await may("project.share"),
		rights: {
			comment: await may("project.comment"),
			write: await may("project.write"),
			manage: await may("project.manage"),
		},
	};
}

/** Whether the viewer follows a project: only a row says so. */
async function followsProject(
	db: DbOrTx,
	viewer: Actor,
	projectId: string,
): Promise<boolean> {
	if (viewer.kind !== "user") return false;
	const [row] = await db
		.select({ state: subscriptions.state })
		.from(subscriptions)
		.where(
			and(
				eq(subscriptions.userId, viewer.userId),
				eq(subscriptions.targetType, "project"),
				eq(subscriptions.targetId, projectId),
			),
		)
		.limit(1);
	return row?.state === "following";
}

export async function createProject(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	input: Partial<CreateProjectInput> & Pick<CreateProjectInput, "name">,
): Promise<ProjectDetailDTO> {
	const data = parseInput(CreateProjectInputSchema, input);
	return runTx(ctx, async (tx) => {
		const ws = await resolveWorkspace(tx, wsRef);
		await assertCan(
			ctx,
			actor,
			"project.create",
			{ type: "workspace", workspaceId: ws.id },
			tx,
		);
		const taken = await takenKeys(tx, ws.id);
		const key = data.key ?? suggestProjectKey(data.name, taken);
		if (taken.includes(key)) throw keyConflict(key, taken);
		const access = await validateAccess(tx, ws.id, data);

		let locale: Locale = DEFAULT_LOCALE;
		if (actor.kind === "user") {
			const [creator] = await tx
				.select({
					locale: users.locale,
					isInstanceAdmin: users.isInstanceAdmin,
					role: memberships.role,
				})
				.from(users)
				.leftJoin(
					memberships,
					and(
						eq(memberships.userId, users.id),
						eq(memberships.workspaceId, ws.id),
					),
				)
				.where(eq(users.id, actor.userId))
				.limit(1);
			if (creator?.locale === "es" || creator?.locale === "en")
				locale = creator.locale;
			if (creator)
				await keepActorInside(
					tx,
					actor.userId,
					creator,
					data.visibility,
					access,
				);
		}

		const now = ctx.now();
		const row = {
			id: ctx.newId(),
			workspaceId: ws.id,
			key,
			name: data.name,
			description: data.description,
			color: data.color,
			icon: data.icon,
			visibility: data.visibility,
			nextNumber: 1,
			createdBy: actor.kind === "user" ? actor.userId : null,
			createdAt: now,
			archivedAt: null,
			agentInstructions: "",
			cyclesEnabled: false,
			cycleWeeks: CYCLE_WEEKS_DEFAULT,
			background: null,
		} satisfies typeof projects.$inferInsert;
		try {
			await tx.insert(projects).values(row);
			await tx.insert(projectKeys).values({
				workspaceId: ws.id,
				key,
				projectId: row.id,
				createdAt: now,
			});
		} catch (e) {
			if (isUniqueViolation(e)) throw keyConflict(key, taken);
			throw e;
		}
		await replaceAccess(tx, row.id, access, now);
		const defaults = DEFAULT_STATUSES[locale];
		const positions = generateNKeysBetween(null, null, defaults.length);
		await tx.insert(statuses).values(
			defaults.map((d, i) => ({
				id: ctx.newId(),
				projectId: row.id,
				name: d.name,
				category: d.category,
				color: d.color,
				position: positions[i] ?? "",
				createdAt: now,
			})),
		);
		announce(tx, projectEvent("created", row, actor, ctx));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "project.created",
			workspaceId: ws.id,
			projectId: row.id,
			targetId: row.id,
			data: { name: row.name, key, visibility: row.visibility },
		});
		return {
			...toProjectDTO(row),
			statuses: await loadStatusDTOs(tx, row.id),
			cyclesEnabled: row.cyclesEnabled,
			cycleWeeks: row.cycleWeeks,
			background: null,
			// Nobody follows a project that did not exist a moment ago.
			following: false,
			...(await viewerRights(ctx, tx, row, actor)),
		};
	});
}

/**
 * The projects of a workspace the actor can read (archived ones only with
 * `archived: true`), by name. One access memo for the whole call, so the
 * number of queries does not grow with the number of projects.
 */
export async function readableProjects(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	db: DbOrTx = ctx.db,
	opts: { archived?: boolean } = {},
): Promise<ProjectRow[]> {
	const rows = await db
		.select()
		.from(projects)
		.where(
			and(
				eq(projects.workspaceId, workspaceId),
				opts.archived === true
					? isNotNull(projects.archivedAt)
					: isNull(projects.archivedAt),
			),
		)
		.orderBy(asc(projects.name), asc(projects.id));
	const memo = createAccessMemo(ctx, actor, workspaceId, db);
	const visible: ProjectRow[] = [];
	for (const row of rows) {
		if (await can(ctx, actor, "project.read", projectResource(row), db, memo))
			visible.push(row);
	}
	return visible;
}

/**
 * Ids of EVERY project of the workspace the actor can read, archived ones
 * included (an archived project is still readable). Evaluates `can` with one
 * access memo, so the number of queries does not grow with the projects.
 */
export async function readableProjectIds(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	db: DbOrTx = ctx.db,
): Promise<string[]> {
	const rows = await db
		.select({ id: projects.id })
		.from(projects)
		.where(eq(projects.workspaceId, workspaceId));
	const memo = createAccessMemo(ctx, actor, workspaceId, db);
	const ids: string[] = [];
	for (const row of rows) {
		const resource: Resource = {
			type: "project",
			workspaceId,
			projectId: row.id,
		};
		if (await can(ctx, actor, "project.read", resource, db, memo))
			ids.push(row.id);
	}
	return ids;
}

export async function listProjects(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	opts: { archived?: boolean } = {},
): Promise<ProjectDTO[]> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const rows = await readableProjects(ctx, actor, ws.id, ctx.db, opts);
	return rows.map(toProjectDTO);
}

export async function getProject(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	ref: string,
): Promise<ProjectDetailDTO> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const project = await resolveProject(ctx.db, ws.id, ref);
	await assertCan(ctx, actor, "project.read", projectResource(project));
	return toProjectDetail(ctx, ctx.db, project, actor);
}

export async function updateProject(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	input: UpdateProjectInput,
): Promise<ProjectDTO> {
	const data = parseInput(UpdateProjectInputSchema, input);
	// A background image the update replaces; its file goes after the transaction.
	let staleFile = null as string | null;
	const updated = await runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.manage",
			tx,
		);
		const changes: Partial<typeof projects.$inferInsert> = {};
		if (data.name !== undefined) changes.name = data.name;
		if (data.color !== undefined) changes.color = data.color;
		if (data.icon !== undefined) changes.icon = data.icon;
		if (data.description !== undefined) changes.description = data.description;
		if (data.agentInstructions !== undefined)
			changes.agentInstructions = data.agentInstructions;
		if (data.cyclesEnabled !== undefined)
			changes.cyclesEnabled = data.cyclesEnabled;
		if (data.cycleWeeks !== undefined) changes.cycleWeeks = data.cycleWeeks;
		if (data.background !== undefined) {
			// A colour or none replaces any image; the image's row goes with it.
			changes.background =
				data.background === null ? null : JSON.stringify(data.background);
			const [image] = await tx
				.delete(boardBackgrounds)
				.where(eq(boardBackgrounds.projectId, project.id))
				.returning({ key: boardBackgrounds.storageKey });
			staleFile = image?.key ?? null;
		}
		if (data.key !== undefined && data.key !== project.key) {
			const [owner] = await tx
				.select({ projectId: projectKeys.projectId })
				.from(projectKeys)
				.where(
					and(
						eq(projectKeys.workspaceId, project.workspaceId),
						eq(projectKeys.key, data.key),
					),
				)
				.limit(1);
			if (owner && owner.projectId !== project.id)
				throw keyConflict(data.key, await takenKeys(tx, project.workspaceId));
			if (!owner) {
				// In a savepoint: after a failed statement PostgreSQL refuses the
				// rest of the transaction, and takenKeys still has to read.
				const key = data.key;
				try {
					await savepoint(tx, async (sp) => {
						await sp.insert(projectKeys).values({
							workspaceId: project.workspaceId,
							key,
							projectId: project.id,
							createdAt: ctx.now(),
						});
					});
				} catch (e) {
					if (isUniqueViolation(e))
						throw keyConflict(
							data.key,
							await takenKeys(tx, project.workspaceId),
						);
					throw e;
				}
			}
			changes.key = data.key;
		}
		if (Object.keys(changes).length > 0) {
			await tx.update(projects).set(changes).where(eq(projects.id, project.id));
			announce(tx, projectEvent("updated", project, actor, ctx));
			// Names of the fields only: descriptions and instructions are content.
			await recordAdminEvent(ctx, tx, actor, {
				kind: "project.updated",
				workspaceId: project.workspaceId,
				projectId: project.id,
				targetId: project.id,
				data: {
					fields: Object.keys(changes).sort().join(","),
					...(changes.name !== undefined ? { name: changes.name } : {}),
					...(changes.key !== undefined ? { key: changes.key } : {}),
				},
			});
		}
		return toProjectDTO({ ...project, ...changes });
	});
	if (staleFile !== null) await removeFile(ctx, staleFile);
	return updated;
}

/** Deletes a stored file whose row is already gone; a failure only leaves an orphan for the sweep. */
export async function removeFile(ctx: Ctx, key: string): Promise<void> {
	await ctx.files
		.delete(key)
		.catch((e: unknown) =>
			ctx.log.warn(
				`[pulso] could not remove stored file ${key}: ${e instanceof Error ? e.message : String(e)}`,
			),
		);
}

export async function setProjectArchived(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	archived: boolean,
): Promise<ProjectDTO> {
	return runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.manage",
			tx,
			{ allowArchived: true },
		);
		if ((project.archivedAt !== null) === archived)
			return toProjectDTO(project);
		const archivedAt = archived ? ctx.now() : null;
		await tx
			.update(projects)
			.set({ archivedAt })
			.where(eq(projects.id, project.id));
		announce(
			tx,
			projectEvent(archived ? "archived" : "unarchived", project, actor, ctx),
		);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "project.archived",
			workspaceId: project.workspaceId,
			projectId: project.id,
			targetId: project.id,
			data: { archived },
		});

		return toProjectDTO({ ...project, archivedAt });
	});
}

async function accessOf(
	db: DbOrTx,
	project: ProjectRow,
): Promise<ProjectAccessDTO> {
	const teamRows = await db
		.select({ id: projectTeams.teamId })
		.from(projectTeams)
		.where(eq(projectTeams.projectId, project.id))
		.orderBy(asc(projectTeams.teamId));
	const memberRows = await db
		.select({ id: projectMembers.userId })
		.from(projectMembers)
		.where(eq(projectMembers.projectId, project.id))
		.orderBy(asc(projectMembers.userId));
	return {
		visibility: project.visibility as ProjectAccessDTO["visibility"],
		teamIds: teamRows.map((r) => r.id),
		memberIds: memberRows.map((r) => r.id),
	};
}

export async function getProjectAccess(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<ProjectAccessDTO> {
	const project = await loadProjectFor(
		ctx,
		actor,
		projectId,
		"project.manage",
		ctx.db,
		{ allowArchived: true },
	);
	return accessOf(ctx.db, project);
}

/** Ids of the workspace members who read the project right now. */
async function readersOf(
	ctx: Ctx,
	tx: DbOrTx,
	project: { id: string; workspaceId: string },
): Promise<string[]> {
	const people = await tx
		.select({ id: memberships.userId })
		.from(memberships)
		.where(eq(memberships.workspaceId, project.workspaceId));
	const resource: Resource = {
		type: "project",
		workspaceId: project.workspaceId,
		projectId: project.id,
	};
	const readers: string[] = [];
	for (const { id } of people)
		if (
			await can(
				ctx,
				{ kind: "user", userId: id, via: "web", sessionId: "-" },
				"project.read",
				resource,
				tx,
			)
		)
			readers.push(id);
	return readers;
}

export async function setProjectAccess(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	input: SetProjectAccessInput,
): Promise<ProjectAccessDTO> {
	const data = parseInput(SetProjectAccessInputSchema, input);
	return runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.manage",
			tx,
		);
		const granted = await tx
			.select({ id: projectMembers.userId })
			.from(projectMembers)
			.where(eq(projectMembers.projectId, project.id));
		const access = await validateAccess(
			tx,
			project.workspaceId,
			data,
			granted.map((g) => g.id),
		);
		if (actor.kind === "user") {
			const [who] = await tx
				.select({
					isInstanceAdmin: users.isInstanceAdmin,
					role: memberships.role,
				})
				.from(users)
				.leftJoin(
					memberships,
					and(
						eq(memberships.userId, users.id),
						eq(memberships.workspaceId, project.workspaceId),
					),
				)
				.where(eq(users.id, actor.userId))
				.limit(1);
			if (who)
				await keepActorInside(tx, actor.userId, who, data.visibility, access);
		}
		const before = await readersOf(ctx, tx, project);
		await tx
			.update(projects)
			.set({ visibility: data.visibility })
			.where(eq(projects.id, project.id));
		await replaceAccess(tx, project.id, access, ctx.now());
		announce(tx, projectEvent("access", project, actor, ctx));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "project.access_changed",
			workspaceId: project.workspaceId,
			projectId: project.id,
			targetId: project.id,
			data: {
				visibility: data.visibility,
				teams: access.teamIds.length,
				members: access.memberIds.length,
			},
		});

		// Whoever stops reading the project never gets the event above: tell them
		// (a targeted `members` one) so their screen drops it.
		const after = new Set(await readersOf(ctx, tx, project));
		for (const userId of before)
			if (!after.has(userId))
				announce(
					tx,
					groupEvent("members", project.workspaceId, null, actor, ctx),
					userId,
				);
		return accessOf(tx, { ...project, visibility: data.visibility });
	});
}
