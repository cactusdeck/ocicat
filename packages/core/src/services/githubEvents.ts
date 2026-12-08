import {
	CreateGithubIntegrationInput,
	extractTaskRefs,
	GITHUB_INTEGRATIONS_PER_WORKSPACE,
	GITHUB_REFS_MAX,
	type GithubIntegrationDTO,
	GithubPullRequestEvent,
	GithubPushEvent,
	type LinkAddedEventData,
	type LinkMoveSkipped,
	type LinkStateEventData,
	PulsoError,
	type StatusEventSource,
	type TaskLinkState,
	UpdateGithubIntegrationInput,
} from "@cactusdeck/pulso-shared";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	integrationDeliveries,
	integrations,
	projectKeys,
	projects,
	statuses,
	taskLinks,
	tasks,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import { assertCan, assertNoToken } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { newWebhookSecret } from "./agents";
import { type EventInput, recordTaskEvents } from "./events";
import { newOrderedId } from "./orderedId";
import type { ProjectRow } from "./projects";
import { announce, taskEvent } from "./realtime";
import type { TaskLinkRow } from "./taskLinks";
import { resolveTask, type TaskRow } from "./taskReads";
import { changeStatusInTx, type StatusRow } from "./tasks";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

/**
 * Integrations → GitHub. An admin of the workspace, with a browser session,
 * connects a repository: Pulso makes a secret (stored encrypted, shown once)
 * and an events address. The server checks GitHub's signature with that
 * secret before anything here runs (`githubSecretFor`); then
 * `handleGithubEvent` links the pull requests and commits that name tasks of
 * the workspace and, if the integration says so, moves those tasks — as the
 * system actor named "GitHub", in one transaction.
 */

type IntegrationRow = typeof integrations.$inferSelect;

/** Who GitHub's changes are by: Pulso itself, named "GitHub" in the history. */
const GITHUB: Actor = { kind: "system", clientName: "GitHub" };

/** Longest title kept for a link. */
const LINK_TITLE_MAX = 300;
/** Longest author name kept (a GitHub login is at most 39). */
const LINK_AUTHOR_MAX = 100;
/** Ids per `IN (…)` lookup. */
const LOOKUP_CHUNK = 500;

const integrationNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos esa integración",
		en: "We could not find that integration",
	});

function toGithubIntegrationDTO(
	ctx: Ctx,
	row: IntegrationRow,
): GithubIntegrationDTO {
	return {
		id: row.id,
		kind: row.kind,
		workspaceId: row.workspaceId,
		label: row.label,
		eventsUrl: `${ctx.publicUrl}/api/v1/integrations/github/${row.id}/events`,
		moveOnOpen: row.moveOnOpen,
		moveOnMerge: row.moveOnMerge,
		lastEventAt: row.lastEventAt,
		createdAt: row.createdAt,
	};
}

/** Administering a workspace's integrations: never with a token; a member is refused, an outsider learns nothing. */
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

/** The integration, once `actor` is known to administer its workspace. */
async function loadManaged(
	ctx: Ctx,
	actor: Actor,
	id: string,
	db: DbOrTx = ctx.db,
): Promise<IntegrationRow> {
	assertNoToken(actor);
	const [row] = await db
		.select()
		.from(integrations)
		.where(eq(integrations.id, id))
		.limit(1);
	if (!row) throw integrationNotFound();
	try {
		await assertManages(ctx, actor, row.workspaceId, db);
	} catch (e) {
		if (e instanceof PulsoError && e.code === "not_found")
			throw integrationNotFound();
		throw e;
	}
	return row;
}

export async function listGithubIntegrations(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
): Promise<GithubIntegrationDTO[]> {
	assertNoToken(actor);
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertManages(ctx, actor, ws.id);
	const rows = await ctx.db
		.select()
		.from(integrations)
		.where(
			and(eq(integrations.workspaceId, ws.id), eq(integrations.kind, "github")),
		)
		.orderBy(asc(integrations.createdAt), asc(integrations.id));
	return rows.map((r) => toGithubIntegrationDTO(ctx, r));
}

/** Connects a repository; the secret is returned here only. */
export async function createGithubIntegration(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	input: CreateGithubIntegrationInput,
): Promise<{ integration: GithubIntegrationDTO; secret: string }> {
	assertNoToken(actor);
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertManages(ctx, actor, ws.id);
	const data = parseInput(CreateGithubIntegrationInput, input);
	// Encryption may touch disk: done before the transaction.
	const secret = newWebhookSecret(ctx);
	const secretEnc = await ctx.secrets.encrypt(secret);
	return runTx(ctx, async (tx) => {
		await assertManages(ctx, actor, ws.id, tx);
		const [n] = await tx
			.select({ n: count() })
			.from(integrations)
			.where(eq(integrations.workspaceId, ws.id));
		if ((n?.n ?? 0) >= GITHUB_INTEGRATIONS_PER_WORKSPACE)
			throw new PulsoError(
				"validation",
				{
					es: `Un espacio puede conectar como máximo ${GITHUB_INTEGRATIONS_PER_WORKSPACE} repositorios`,
					en: `A workspace can connect at most ${GITHUB_INTEGRATIONS_PER_WORKSPACE} repositories`,
				},
				{ field: "label", max: GITHUB_INTEGRATIONS_PER_WORKSPACE },
			);
		const row: IntegrationRow = {
			id: ctx.newId(),
			workspaceId: ws.id,
			kind: "github",
			label: data.label,
			secretEnc,
			moveOnOpen: true,
			moveOnMerge: true,
			lastEventAt: null,
			createdBy: actor.kind === "user" ? actor.userId : null,
			createdAt: ctx.now(),
		};
		await tx.insert(integrations).values(row);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "integration.changed",
			workspaceId: ws.id,
			projectId: null,
			targetId: row.id,
			data: { integration: "github", change: "created", label: row.label },
		});
		return { integration: toGithubIntegrationDTO(ctx, row), secret };
	});
}

/** Renames it or turns its moves on and off. */
export async function updateGithubIntegration(
	ctx: Ctx,
	actor: Actor,
	id: string,
	input: UpdateGithubIntegrationInput,
): Promise<GithubIntegrationDTO> {
	await loadManaged(ctx, actor, id);
	const data = parseInput(UpdateGithubIntegrationInput, input);
	return runTx(ctx, async (tx) => {
		const current = await loadManaged(ctx, actor, id, tx);
		const next: IntegrationRow = {
			...current,
			label: data.label ?? current.label,
			moveOnOpen: data.moveOnOpen ?? current.moveOnOpen,
			moveOnMerge: data.moveOnMerge ?? current.moveOnMerge,
		};
		await tx
			.update(integrations)
			.set({
				label: next.label,
				moveOnOpen: next.moveOnOpen,
				moveOnMerge: next.moveOnMerge,
			})
			.where(eq(integrations.id, current.id));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "integration.changed",
			workspaceId: current.workspaceId,
			projectId: null,
			targetId: current.id,
			data: {
				integration: "github",
				change: "updated",
				label: next.label,
				moveOnOpen: next.moveOnOpen,
				moveOnMerge: next.moveOnMerge,
			},
		});
		return toGithubIntegrationDTO(ctx, next);
	});
}

/** Disconnects the repository: its events answer "not found" from now on. The links it made stay. */
export async function deleteGithubIntegration(
	ctx: Ctx,
	actor: Actor,
	id: string,
): Promise<void> {
	await loadManaged(ctx, actor, id);
	await runTx(ctx, async (tx) => {
		const row = await loadManaged(ctx, actor, id, tx);
		await tx.delete(integrations).where(eq(integrations.id, row.id));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "integration.changed",
			workspaceId: row.workspaceId,
			projectId: null,
			targetId: row.id,
			data: { integration: "github", change: "deleted", label: row.label },
		});
	});
}

/** A new secret, returned once; the old one stops signing at once. */
export async function rotateGithubSecret(
	ctx: Ctx,
	actor: Actor,
	id: string,
): Promise<{ integration: GithubIntegrationDTO; secret: string }> {
	await loadManaged(ctx, actor, id);
	const secret = newWebhookSecret(ctx);
	const secretEnc = await ctx.secrets.encrypt(secret);
	return runTx(ctx, async (tx) => {
		const row = await loadManaged(ctx, actor, id, tx);
		await tx
			.update(integrations)
			.set({ secretEnc })
			.where(eq(integrations.id, row.id));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "integration.changed",
			workspaceId: row.workspaceId,
			projectId: null,
			targetId: row.id,
			data: {
				integration: "github",
				change: "updated",
				label: row.label,
				rotated: true,
			},
		});

		return {
			integration: toGithubIntegrationDTO(ctx, { ...row, secretEnc }),
			secret,
		};
	});
}

/**
 * The encrypted secret of a GitHub integration, for the events route to check
 * the signature before reading the body; `null` when there is no such
 * integration. Internal: no actor, never shown to anyone.
 */
export async function githubSecretFor(
	ctx: Ctx,
	id: string,
): Promise<{ secretEnc: string; workspaceId: string } | null> {
	const [row] = await ctx.db
		.select({
			secretEnc: integrations.secretEnc,
			workspaceId: integrations.workspaceId,
		})
		.from(integrations)
		.where(and(eq(integrations.id, id), eq(integrations.kind, "github")))
		.limit(1);
	return row ?? null;
}

/** One thing to link: a pull request or a commit, with the text its references are read from. */
interface Linkable {
	externalId: string;
	kind: "pr" | "commit";
	repo: string;
	number: number | null;
	sha: string | null;
	title: string;
	state: TaskLinkState;
	author: string | null;
	url: string;
	texts: string[];
}

/** What a pull request event asks of its tasks: start them, finish them, or nothing. */
type Move = "start" | "finish" | null;

const clip = (s: string, max: number) =>
	s.length > max ? `${s.slice(0, max - 1)}…` : s;

const authorOf = (name: string | undefined) =>
	name ? clip(name, LINK_AUTHOR_MAX) : null;

function pullRequestOf(payload: unknown): {
	item: Linkable;
	move: Move;
	source: StatusEventSource;
} {
	const e = parseInput(GithubPullRequestEvent, payload);
	const p = e.pull_request;
	const repo = e.repository.full_name;
	const merged = p.merged === true;
	const state: TaskLinkState = merged
		? "merged"
		: p.state === "closed"
			? "closed"
			: "open";
	// Reopened and edited never move; a draft starts nothing until it is ready.
	const move: Move =
		(e.action === "opened" && p.draft !== true) ||
		e.action === "ready_for_review"
			? "start"
			: e.action === "closed" && merged
				? "finish"
				: null;
	return {
		item: {
			externalId: `pr:${repo}#${p.number}`,
			kind: "pr",
			repo,
			number: p.number,
			sha: null,
			title: clip(p.title, LINK_TITLE_MAX),
			state,
			author: authorOf(p.user?.login),
			url: p.html_url,
			texts: [p.title, p.body ?? "", p.head?.ref ?? ""],
		},
		move,
		source: { provider: "github", kind: "pr", repo, number: p.number },
	};
}

function commitsOf(payload: unknown): Linkable[] {
	const e = parseInput(GithubPushEvent, payload);
	const repo = e.repository.full_name;
	// A commit pushed to the default branch is in; elsewhere it is still open.
	const onDefault =
		e.repository.default_branch !== undefined &&
		e.ref === `refs/heads/${e.repository.default_branch}`;
	return e.commits.map((c) => ({
		externalId: `commit:${c.id}`,
		kind: "commit",
		repo,
		number: null,
		sha: c.id,
		title: clip(c.message.split("\n", 1)[0]?.trim() ?? "", LINK_TITLE_MAX),
		state: onDefault ? "merged" : "open",
		author: authorOf(c.author?.username ?? c.author?.name),
		url: c.url,
		texts: [c.message],
	}));
}

/** Upper-case keys (current and older) of the workspace's projects that are not archived, with their project. */
async function liveKeys(
	tx: Tx,
	workspaceId: string,
): Promise<Map<string, string>> {
	const rows = await tx
		.select({ key: projectKeys.key, projectId: projectKeys.projectId })
		.from(projectKeys)
		.innerJoin(projects, eq(projects.id, projectKeys.projectId))
		.where(
			and(
				eq(projectKeys.workspaceId, workspaceId),
				isNull(projects.archivedAt),
			),
		);
	return new Map(rows.map((r) => [r.key.toUpperCase(), r.projectId]));
}

/** The tasks one item reaches: all of them, and which ones its current text names. */
interface Reach {
	tasks: TaskRow[];
	named: Set<string>;
}

/**
 * The tasks each item reaches: the ones its text names now (at most
 * `GITHUB_REFS_MAX` distinct references in the whole event, live tasks of
 * live projects of this workspace) and the ones already linked to it — a
 * link stays when the reference is edited out, but only `named` tasks move.
 */
async function targetsOf(
	tx: Tx,
	workspaceId: string,
	items: Linkable[],
): Promise<Map<Linkable, Reach>> {
	const keys = await liveKeys(tx, workspaceId);
	const keySet = new Set(keys.keys());
	const liveProjects = new Set(keys.values());
	const byRef = new Map<string, TaskRow | null>();
	const out = new Map<Linkable, Reach>();
	const linked = await alreadyLinked(
		tx,
		workspaceId,
		items.map((i) => i.externalId),
	);
	for (const item of items) {
		const found = new Map<string, TaskRow>();
		for (const text of item.texts) {
			for (const ref of extractTaskRefs(text, keySet, GITHUB_REFS_MAX)) {
				const id = `${ref.key}-${ref.number}`;
				if (!byRef.has(id)) {
					if (byRef.size >= GITHUB_REFS_MAX) continue;
					let task: TaskRow | null = null;
					try {
						task = await resolveTask(tx, workspaceId, id);
					} catch (e) {
						if (!(e instanceof PulsoError)) throw e;
					}
					byRef.set(id, task && liveProjects.has(task.projectId) ? task : null);
				}
				const task = byRef.get(id);
				if (task) found.set(task.id, task);
			}
		}
		const named = new Set(found.keys());
		for (const task of linked.get(item.externalId) ?? [])
			found.set(task.id, task);
		out.set(item, { tasks: [...found.values()], named });
	}
	return out;
}

/** Live tasks of live projects of the workspace already linked to each external id; a few queries for a push of hundreds of commits. */
async function alreadyLinked(
	tx: Tx,
	workspaceId: string,
	externalIds: string[],
): Promise<Map<string, TaskRow[]>> {
	const out = new Map<string, TaskRow[]>();
	for (let i = 0; i < externalIds.length; i += LOOKUP_CHUNK) {
		const rows = await tx
			.select({ externalId: taskLinks.externalId, task: tasks })
			.from(taskLinks)
			.innerJoin(tasks, eq(tasks.id, taskLinks.taskId))
			.innerJoin(projects, eq(projects.id, tasks.projectId))
			.where(
				and(
					inArray(taskLinks.externalId, externalIds.slice(i, i + LOOKUP_CHUNK)),
					eq(projects.workspaceId, workspaceId),
					isNull(projects.archivedAt),
					isNull(tasks.deletedAt),
				),
			);
		for (const r of rows) {
			const list = out.get(r.externalId) ?? [];
			list.push(r.task);
			out.set(r.externalId, list);
		}
	}
	return out;
}

/**
 * A link's state after this event. A commit that reached the default branch
 * stays `merged`: merging main into a branch pushes the same commits again,
 * to a branch that is not the default one.
 */
function stateAfter(item: Linkable, before: TaskLinkState): TaskLinkState {
	return item.kind === "commit" && before === "merged" ? "merged" : item.state;
}

/** The first status (by position) of `category` in the project, if any. */
async function firstOf(
	tx: Tx,
	projectId: string,
	category: "started" | "done",
): Promise<StatusRow | null> {
	const [row] = await tx
		.select()
		.from(statuses)
		.where(
			and(eq(statuses.projectId, projectId), eq(statuses.category, category)),
		)
		.orderBy(asc(statuses.position))
		.limit(1);
	return row ?? null;
}

const MOVES_FROM: Record<"start" | "finish", string[]> = {
	start: ["backlog", "unstarted"],
	finish: ["backlog", "unstarted", "started"],
};

/**
 * Where `move` takes the task: its target status, `"stay"` when its
 * category does not move (already started, done or canceled), or
 * `"no_status"` when the project has no status to go to.
 */
async function destinationOf(
	tx: Tx,
	task: TaskRow,
	move: "start" | "finish",
): Promise<StatusRow | "stay" | LinkMoveSkipped> {
	const [current] = await tx
		.select({ category: statuses.category })
		.from(statuses)
		.where(eq(statuses.id, task.statusId))
		.limit(1);
	if (!current || !MOVES_FROM[move].includes(current.category)) return "stay";
	const target = await firstOf(
		tx,
		task.projectId,
		move === "start" ? "started" : "done",
	);
	return target ?? "no_status";
}

/**
 * Handles one GitHub event whose signature the server already checked:
 * `pull_request` and `push` link (and may move) tasks; `ping` only records
 * that GitHub reached Pulso. A delivery id seen in the last seven days has no
 * second effect. Everything happens in one transaction, so a failure leaves
 * nothing half done. Returns how many links were made and tasks moved.
 */
export async function handleGithubEvent(
	ctx: Ctx,
	integrationId: string,
	event: "pull_request" | "push" | "ping",
	deliveryId: string,
	payload: unknown,
): Promise<{ linked: number; moved: number }> {
	// Reading the payload is pure: a body GitHub would never send fails before any write.
	const pr = event === "pull_request" ? pullRequestOf(payload) : null;
	const items =
		pr !== null ? [pr.item] : event === "push" ? commitsOf(payload) : [];
	return runTx(ctx, async (tx) => {
		const [integration] = await tx
			.select()
			.from(integrations)
			.where(
				and(
					eq(integrations.id, integrationId),
					eq(integrations.kind, "github"),
				),
			)
			.limit(1);
		if (!integration) throw integrationNotFound();
		const now = ctx.now();
		await tx
			.update(integrations)
			.set({ lastEventAt: now })
			.where(eq(integrations.id, integration.id));
		const none = { linked: 0, moved: 0 };
		if (event === "ping") return none;
		const [seen] = await tx
			.select({ id: integrationDeliveries.deliveryId })
			.from(integrationDeliveries)
			.where(
				and(
					eq(integrationDeliveries.integrationId, integration.id),
					eq(integrationDeliveries.deliveryId, deliveryId),
				),
			)
			.limit(1);
		if (seen) return none;
		await tx.insert(integrationDeliveries).values({
			integrationId: integration.id,
			deliveryId,
			createdAt: now,
		});

		const reached = await targetsOf(tx, integration.workspaceId, items);
		const move: Move =
			pr?.move === "start" && integration.moveOnOpen
				? "start"
				: pr?.move === "finish" && integration.moveOnMerge
					? "finish"
					: null;

		// Decide each task's move first: a missing status is told in the link's own line.
		const destinations = new Map<
			string,
			StatusRow | "stay" | LinkMoveSkipped
		>();
		if (move !== null)
			for (const { tasks: list, named } of reached.values())
				for (const task of list)
					if (named.has(task.id) && !destinations.has(task.id))
						destinations.set(task.id, await destinationOf(tx, task, move));
		const skipped = (taskId: string) =>
			destinations.get(taskId) === "no_status"
				? { moveSkipped: "no_status" as const }
				: {};

		let linked = 0;
		const history: { taskId: string; events: EventInput[] }[] = [];
		const touched = new Map<string, TaskRow>();
		for (const [item, { tasks: list }] of reached) {
			if (list.length === 0) continue;
			const existing = await tx
				.select()
				.from(taskLinks)
				.where(
					and(
						eq(taskLinks.externalId, item.externalId),
						inArray(
							taskLinks.taskId,
							list.map((t) => t.id),
						),
					),
				);
			const byTask = new Map<string, TaskLinkRow>(
				existing.map((l) => [l.taskId, l]),
			);
			for (const task of list) {
				const before = byTask.get(task.id);
				if (!before) {
					const id = newOrderedId(ctx);
					await tx.insert(taskLinks).values({
						id,
						taskId: task.id,
						provider: "github",
						kind: item.kind,
						externalId: item.externalId,
						repo: item.repo,
						number: item.number,
						sha: item.sha,
						title: item.title,
						state: item.state,
						author: item.author,
						url: item.url,
						createdAt: now,
						updatedAt: now,
					});
					const data: LinkAddedEventData = {
						linkId: id,
						kind: item.kind,
						repo: item.repo,
						number: item.number,
						sha: item.sha,
						title: item.title,
						state: item.state,
						...skipped(task.id),
					};
					history.push({
						taskId: task.id,
						events: [{ kind: "link_added", data }],
					});
					touched.set(task.id, task);
					linked += 1;
					continue;
				}
				const state = stateAfter(item, before.state);
				const changed =
					before.title !== item.title ||
					before.state !== state ||
					before.author !== item.author ||
					before.url !== item.url;
				if (!changed) continue;
				await tx
					.update(taskLinks)
					.set({
						title: item.title,
						state,
						author: item.author,
						url: item.url,
						updatedAt: now,
					})
					.where(eq(taskLinks.id, before.id));
				if (before.state !== state) {
					const data: LinkStateEventData = {
						linkId: before.id,
						kind: item.kind,
						repo: item.repo,
						number: item.number,
						sha: item.sha,
						from: before.state,
						to: state,
						...skipped(task.id),
					};
					history.push({
						taskId: task.id,
						events: [{ kind: "link_state", data }],
					});
				}
				touched.set(task.id, task);
			}
		}
		if (history.length > 0) await recordTaskEvents(ctx, tx, GITHUB, history);

		const projectsById = new Map<string, ProjectRow | null>();
		const projectOf = async (id: string) => {
			if (!projectsById.has(id)) {
				const [row] = await tx
					.select()
					.from(projects)
					.where(eq(projects.id, id))
					.limit(1);
				projectsById.set(id, row ?? null);
			}
			return projectsById.get(id) ?? null;
		};
		let moved = 0;
		for (const [taskId, destination] of destinations) {
			if (typeof destination === "string") continue;
			const [task] = await tx
				.select()
				.from(tasks)
				.where(eq(tasks.id, taskId))
				.limit(1);
			if (!task || task.statusId === destination.id) continue;
			const project = await projectOf(task.projectId);
			if (!project) continue;
			await changeStatusInTx(ctx, GITHUB, tx, task, project, destination, {
				...(pr ? { source: pr.source } : {}),
			});
			moved += 1;
		}

		for (const task of touched.values()) {
			const project = await projectOf(task.projectId);
			if (!project) continue;
			announce(tx, taskEvent("updated", task, project, GITHUB, ctx));
		}
		return { linked, moved };
	});
}
