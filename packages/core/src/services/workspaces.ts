import {
	type CreateWorkspaceInput,
	CreateWorkspaceInput as CreateWorkspaceInputSchema,
	PulsoError,
	slugify,
	type UpdateWorkspaceInput,
	UpdateWorkspaceInput as UpdateWorkspaceInputSchema,
	type WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { and, asc, eq } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { memberships, workspaces } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { assertCan } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { toWorkspaceDTO } from "./mappers";
import { announce, groupEvent } from "./realtime";
import { requireUser } from "./users";
import { parseInput } from "./validate";

const SLUG_MAX = 40;

export const workspaceNotFound = () =>
	new PulsoError("not_found", "No encontramos ese espacio de trabajo");

/** Finds a workspace by id, then by slug; unknown refs are `not_found`. */
export async function resolveWorkspace(
	db: DbOrTx,
	ref: string,
): Promise<typeof workspaces.$inferSelect> {
	const [byId] = await db
		.select()
		.from(workspaces)
		.where(eq(workspaces.id, ref))
		.limit(1);
	if (byId) return byId;
	const [bySlug] = await db
		.select()
		.from(workspaces)
		.where(eq(workspaces.slug, ref))
		.limit(1);
	if (bySlug) return bySlug;
	throw workspaceNotFound();
}

async function slugTaken(db: DbOrTx, slug: string): Promise<boolean> {
	const [row] = await db
		.select({ id: workspaces.id })
		.from(workspaces)
		.where(eq(workspaces.slug, slug))
		.limit(1);
	return row !== undefined;
}

async function slugConflict(db: DbOrTx, slug: string): Promise<PulsoError> {
	let suggestion = "";
	for (let n = 2; ; n++) {
		const suffix = `-${n}`;
		const base = slug.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, "");
		suggestion = `${base}${suffix}`;
		if (!(await slugTaken(db, suggestion))) break;
	}
	return new PulsoError("conflict", "Ya existe un espacio con esa dirección", {
		field: "slug",
		suggestion,
	});
}

export async function createWorkspace(
	ctx: Ctx,
	actor: Actor,
	input: CreateWorkspaceInput,
): Promise<WorkspaceDTO> {
	const data = parseInput(CreateWorkspaceInputSchema, input);
	const derived = slugify(data.name);
	const slug = data.slug ?? (derived.length >= 2 ? derived : "equipo");
	return runTx(ctx, async (tx) => {
		await assertCan(ctx, actor, "workspace.create", { type: "instance" }, tx);
		const creator = await requireUser(tx, actor);
		if (await slugTaken(tx, slug)) throw await slugConflict(tx, slug);
		const now = ctx.now();
		const row = {
			id: ctx.newId(),
			slug,
			name: data.name,
			createdAt: now,
			mcpAllowDelete: false,
			appearance: null,
		};
		await tx.insert(workspaces).values(row);
		await tx.insert(memberships).values({
			workspaceId: row.id,
			userId: creator.id,
			role: "admin",
			createdAt: now,
		});
		await recordAdminEvent(ctx, tx, actor, {
			kind: "workspace.created",
			workspaceId: row.id,
			projectId: null,
			targetId: row.id,
			data: { name: row.name, slug: row.slug },
		});
		return toWorkspaceDTO(row);
	});
}

export async function listWorkspaces(
	ctx: Ctx,
	actor: Actor,
): Promise<WorkspaceDTO[]> {
	const user = await requireUser(ctx.db, actor);
	const order = [asc(workspaces.name), asc(workspaces.id)] as const;
	// A token belongs to one workspace: the others do not exist for it.
	if (actor.kind === "user" && actor.token) {
		const rows = await ctx.db
			.select({ workspace: workspaces })
			.from(memberships)
			.innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
			.where(
				and(
					eq(memberships.userId, user.id),
					eq(memberships.workspaceId, actor.token.workspaceId),
				),
			)
			.orderBy(...order);
		return rows.map((r) => toWorkspaceDTO(r.workspace));
	}
	if (user.isInstanceAdmin) {
		const rows = await ctx.db
			.select()
			.from(workspaces)
			.orderBy(...order);
		return rows.map(toWorkspaceDTO);
	}
	const rows = await ctx.db
		.select({ workspace: workspaces })
		.from(memberships)
		.innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
		.where(eq(memberships.userId, user.id))
		.orderBy(...order);
	return rows.map((r) => toWorkspaceDTO(r.workspace));
}

export async function getWorkspace(
	ctx: Ctx,
	actor: Actor,
	ref: string,
): Promise<WorkspaceDTO> {
	const ws = await resolveWorkspace(ctx.db, ref);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	return toWorkspaceDTO(ws);
}

export async function updateWorkspace(
	ctx: Ctx,
	actor: Actor,
	ref: string,
	input: UpdateWorkspaceInput,
): Promise<WorkspaceDTO> {
	const patch = parseInput(UpdateWorkspaceInputSchema, input);
	return runTx(ctx, async (tx) => {
		const ws = await resolveWorkspace(tx, ref);
		await assertCan(
			ctx,
			actor,
			"workspace.manage",
			{ type: "workspace", workspaceId: ws.id },
			tx,
		);
		const changes: { name?: string; slug?: string; mcpAllowDelete?: boolean } =
			{};
		if (patch.name !== undefined) changes.name = patch.name;
		if (
			patch.mcpAllowDelete !== undefined &&
			patch.mcpAllowDelete !== ws.mcpAllowDelete
		)
			changes.mcpAllowDelete = patch.mcpAllowDelete;
		if (patch.slug !== undefined && patch.slug !== ws.slug) {
			if (await slugTaken(tx, patch.slug))
				throw await slugConflict(tx, patch.slug);
			changes.slug = patch.slug;
		}
		if (Object.keys(changes).length === 0) return toWorkspaceDTO(ws);
		await tx.update(workspaces).set(changes).where(eq(workspaces.id, ws.id));
		announce(tx, groupEvent("members", ws.id, null, actor, ctx));
		const renamed = {
			...(changes.name !== undefined && changes.name !== ws.name
				? { name: changes.name }
				: {}),
			...(changes.slug !== undefined ? { slug: changes.slug } : {}),
		};
		if (Object.keys(renamed).length > 0)
			await recordAdminEvent(ctx, tx, actor, {
				kind: "workspace.updated",
				workspaceId: ws.id,
				projectId: null,
				targetId: ws.id,
				data: renamed,
			});
		if (changes.mcpAllowDelete !== undefined)
			await recordAdminEvent(ctx, tx, actor, {
				kind: "settings.changed",
				workspaceId: ws.id,
				projectId: null,
				targetId: ws.id,
				data: { mcpAllowDelete: changes.mcpAllowDelete },
			});
		return toWorkspaceDTO({ ...ws, ...changes });
	});
}
