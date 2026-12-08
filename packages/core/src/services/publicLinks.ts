import {
	type ColorName,
	formatTaskRef,
	PUBLIC_COLUMN_MAX,
	PUBLIC_LINK_TOKEN,
	type PublicBoardDTO,
	type PublicCardDTO,
	type PublicLinkDTO,
	PulsoError,
} from "@cactusdeck/pulso-shared";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	labels,
	projects,
	publicLinks,
	statuses,
	taskLabels,
	tasks,
	users,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { recordAdminEvent } from "./adminEvents";
import { loadProjectFor, type ProjectRow } from "./projects";

/**
 * One answer for every link that does not open a board: unknown, malformed,
 * revoked, of an archived or deleted project. Nothing tells them apart.
 */
const linkNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos ese tablero",
		en: "We could not find that board",
	});

const urlOf = (ctx: Ctx, token: string) => `${ctx.publicUrl}/public/${token}`;

/** The project's live link (at most one) and its creator's name, if the account still exists. */
async function liveLink(db: DbOrTx, projectId: string) {
	const [row] = await db
		.select({
			tokenEnc: publicLinks.tokenEnc,
			createdAt: publicLinks.createdAt,
			creator: users.name,
		})
		.from(publicLinks)
		.leftJoin(users, eq(users.id, publicLinks.createdBy))
		.where(
			and(eq(publicLinks.projectId, projectId), isNull(publicLinks.revokedAt)),
		)
		.limit(1);
	return row ?? null;
}

/**
 * The link as its managers see it. A token this installation's `secret.key`
 * cannot read (a database restored without its key) is still live: `url` is
 * then `null`, and the log says so without any part of it.
 */
async function toLinkDTO(
	ctx: Ctx,
	project: ProjectRow,
	row: { tokenEnc: string; createdAt: number; creator: string | null },
): Promise<PublicLinkDTO> {
	let url: string | null = null;
	try {
		url = urlOf(ctx, await ctx.secrets.decrypt(row.tokenEnc));
	} catch {
		ctx.log.warn(
			`[pulso] el enlace público del proyecto ${project.id} no se puede descifrar con este secret.key (¿una base restaurada sin el suyo?): cámbialo o desactívalo en Ajustes → Compartir.`,
		);
	}
	return {
		url,
		createdAt: row.createdAt,
		createdBy: row.creator === null ? null : { name: row.creator },
	};
}

/** The project's public link, or `null` when it has none. Also on an archived project. */
export async function getPublicLink(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<PublicLinkDTO | null> {
	const project = await loadProjectFor(
		ctx,
		actor,
		projectId,
		"project.share",
		ctx.db,
		{ allowArchived: true },
	);
	const row = await liveLink(ctx.db, project.id);
	return row ? toLinkDTO(ctx, project, row) : null;
}

/**
 * A new public link for the project ("Crear enlace" and "Cambiar enlace"):
 * the live one, if any, is revoked in the same transaction. The token is
 * shown here and by `getPublicLink`; only its hash finds it, and it never
 * reaches a log or an event.
 */
export async function createPublicLink(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<PublicLinkDTO> {
	const token = ctx.randomToken();
	const tokenHash = await ctx.sha256(token);
	const tokenEnc = await ctx.secrets.encrypt(token);
	return runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.share",
			tx,
		);
		const now = ctx.now();
		await tx
			.update(publicLinks)
			.set({ revokedAt: now, tokenEnc: "" })
			.where(
				and(
					eq(publicLinks.projectId, project.id),
					isNull(publicLinks.revokedAt),
				),
			);
		const createdBy = actor.kind === "user" ? actor.userId : null;
		await tx.insert(publicLinks).values({
			id: ctx.newId(),
			projectId: project.id,
			tokenHash,
			tokenEnc,
			createdBy,
			createdAt: now,
		});
		await recordAdminEvent(ctx, tx, actor, {
			kind: "project.shared",
			workspaceId: project.workspaceId,
			projectId: project.id,
			targetId: project.id,
			data: { change: "created" },
		});
		const [creator] = createdBy
			? await tx
					.select({ name: users.name })
					.from(users)
					.where(eq(users.id, createdBy))
					.limit(1)
			: [];
		return {
			url: urlOf(ctx, token),
			createdAt: now,
			createdBy: creator ? { name: creator.name } : null,
		};
	});
}

/** Turns the project's public link off ("Desactivar"); quiet when there is none. */
export async function revokePublicLink(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.share",
			tx,
			{ allowArchived: true },
		);
		// The dead token is not kept readable: only its hash stays.
		const revoked = await tx
			.update(publicLinks)
			.set({ revokedAt: ctx.now(), tokenEnc: "" })
			.where(
				and(
					eq(publicLinks.projectId, project.id),
					isNull(publicLinks.revokedAt),
				),
			)
			.returning({ id: publicLinks.id });
		if (revoked.length === 0) return;
		await recordAdminEvent(ctx, tx, actor, {
			kind: "project.shared",
			workspaceId: project.workspaceId,
			projectId: project.id,
			targetId: project.id,
			data: { change: "revoked" },
		});
	});
}

const chunked = <T>(items: T[], size = 500): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size)
		out.push(items.slice(i, i + size));
	return out;
};

/**
 * The read-only board behind a public link, for anyone who has it: no actor.
 * Every link that does not open a board (unknown, malformed, revoked, of an
 * archived or deleted project) is the same `not_found`. `admit` runs once the
 * link is found and before the board is read (the server counts the read
 * there; when it throws, nothing more is read).
 *
 * Plain reads through `ctx.db`, never `runTx`: an anonymous route must not
 * queue behind (or hold up) the installation's writes. A card moved between
 * two of these reads may show twice or not at all until the next poll.
 */
export async function readPublicBoard(
	ctx: Ctx,
	token: string,
	opts: { admit?: () => void } = {},
): Promise<PublicBoardDTO> {
	if (typeof token !== "string" || !PUBLIC_LINK_TOKEN.test(token))
		throw linkNotFound();
	const tokenHash = await ctx.sha256(token);
	const db = ctx.db;
	const [project] = await db
		.select({
			id: projects.id,
			name: projects.name,
			key: projects.key,
			color: projects.color,
			icon: projects.icon,
		})
		.from(publicLinks)
		.innerJoin(projects, eq(projects.id, publicLinks.projectId))
		.where(
			and(
				eq(publicLinks.tokenHash, tokenHash),
				isNull(publicLinks.revokedAt),
				isNull(projects.archivedAt),
			),
		)
		.limit(1);
	if (!project) throw linkNotFound();
	opts.admit?.();

	const columns = await db
		.select({
			id: statuses.id,
			name: statuses.name,
			category: statuses.category,
			color: statuses.color,
		})
		.from(statuses)
		.where(eq(statuses.projectId, project.id))
		.orderBy(asc(statuses.position));
	const totals = new Map(
		(
			await db
				.select({ statusId: tasks.statusId, n: count() })
				.from(tasks)
				.where(and(eq(tasks.projectId, project.id), isNull(tasks.deletedAt)))
				.groupBy(tasks.statusId)
		).map((r) => [r.statusId, r.n]),
	);
	// The first cards of each column, in the project's order: one bounded read per column.
	const cardsOf = new Map<
		string,
		{
			id: string;
			number: number;
			title: string;
			type: string;
			priority: string;
			dueDate: string | null;
		}[]
	>();
	for (const column of columns) {
		if ((totals.get(column.id) ?? 0) === 0) continue;
		cardsOf.set(
			column.id,
			await db
				.select({
					id: tasks.id,
					number: tasks.number,
					title: tasks.title,
					type: tasks.type,
					priority: tasks.priority,
					dueDate: tasks.dueDate,
				})
				.from(tasks)
				.where(
					and(
						eq(tasks.projectId, project.id),
						eq(tasks.statusId, column.id),
						isNull(tasks.deletedAt),
					),
				)
				.orderBy(asc(tasks.rank))
				.limit(PUBLIC_COLUMN_MAX),
		);
	}

	// Labels and sub-task progress of the visible cards only, in batches.
	const visible = [...cardsOf.values()].flat().map((t) => t.id);
	const labelsOf = new Map<string, PublicCardDTO["labels"]>();
	const subtasksOf = new Map<string, { total: number; done: number }>();
	for (const part of chunked(visible)) {
		const l = await db
			.select({
				taskId: taskLabels.taskId,
				name: labels.name,
				color: labels.color,
			})
			.from(taskLabels)
			.innerJoin(labels, eq(labels.id, taskLabels.labelId))
			.where(inArray(taskLabels.taskId, part))
			.orderBy(asc(labels.name), asc(labels.id));
		for (const r of l)
			labelsOf.set(r.taskId, [
				...(labelsOf.get(r.taskId) ?? []),
				{ name: r.name, color: r.color as ColorName },
			]);
		const c = await db
			.select({
				parentId: tasks.parentId,
				category: statuses.category,
				n: count(),
			})
			.from(tasks)
			.innerJoin(statuses, eq(statuses.id, tasks.statusId))
			.where(and(inArray(tasks.parentId, part), isNull(tasks.deletedAt)))
			.groupBy(tasks.parentId, statuses.category);
		// Like the board: cancelled sub-tasks do not count.
		for (const r of c) {
			if (r.parentId === null || r.category === "canceled") continue;
			const cur = subtasksOf.get(r.parentId) ?? { total: 0, done: 0 };
			cur.total += r.n;
			if (r.category === "done") cur.done += r.n;
			subtasksOf.set(r.parentId, cur);
		}
	}

	return {
		project: {
			name: project.name,
			key: project.key,
			color: project.color as PublicBoardDTO["project"]["color"],
			icon: project.icon as PublicBoardDTO["project"]["icon"],
		},
		columns: columns.map((column) => ({
			name: column.name,
			category:
				column.category as PublicBoardDTO["columns"][number]["category"],
			color: column.color as ColorName,
			total: totals.get(column.id) ?? 0,
			cards: (cardsOf.get(column.id) ?? []).map((t) => ({
				ref: formatTaskRef(project.key, t.number),
				title: t.title,
				type: t.type as PublicCardDTO["type"],
				priority: t.priority as PublicCardDTO["priority"],
				dueDate: t.dueDate,
				labels: labelsOf.get(t.id) ?? [],
				subtasks: subtasksOf.get(t.id) ?? { total: 0, done: 0 },
			})),
		})),
		generatedAt: ctx.now(),
	};
}
