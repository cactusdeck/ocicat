import {
	type Actor,
	addRelation,
	type Ctx,
	claimTask,
	createComment,
	createTasks,
	deleteTask,
	getContext,
	getTaskById,
	getWorkspace,
	type HumanRefs,
	listActivity,
	listLabels,
	listProjects,
	listRecentComments,
	listStatuses,
	myQueue,
	releaseClaim,
	removeRelation,
	requireUser,
	resolveRefs,
	searchTasks,
	undo as undoChanges,
	updateTask,
	updateTasks,
	withClaims,
} from "@cactusdeck/pulso-core";
import {
	type AddCommentInput,
	type BulkUpdateInput,
	type ClaimIssueInput,
	type CreateIssueInput,
	type DeleteIssueInput,
	type FilterCondition,
	type GetContextInput,
	type GetIssueInput,
	type LinkIssuesInput,
	type ListProjectsInput,
	MCP_TOOL_INPUTS,
	type McpToolName,
	type MyQueueInput,
	PulsoError,
	type ReleaseIssueInput,
	type SearchIssuesInput,
	STATUS_CATEGORIES,
	type TaskSummaryDTO,
	type UndoInput,
	type UpdateIssueInput,
	type UpdateTaskInput,
} from "@cactusdeck/pulso-shared";
import type {
	McpServer,
	RegisteredTool,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RateLimiter } from "../rateLimit";
import {
	clip,
	compactDetail,
	compactTask,
	decodeOffset,
	encodeOffset,
	errorText,
	failure,
	type McpLocale,
	type Names,
	pick,
	respond,
	type ToolReply,
} from "./format";
import { loadNames } from "./names";

/** What a tool call knows: the services' context, who is calling and in which language to answer. */
export interface Call {
	ctx: Ctx;
	actor: Actor;
	/** The workspace of the token. */
	ws: string;
	locale: McpLocale;
}

type Inputs = {
	search_issues: SearchIssuesInput;
	get_issue: GetIssueInput;
	create_issue: CreateIssueInput;
	update_issue: UpdateIssueInput;
	bulk_update: BulkUpdateInput;
	add_comment: AddCommentInput;
	link_issues: LinkIssuesInput;
	list_projects: ListProjectsInput;
	my_queue: MyQueueInput;
	claim_issue: ClaimIssueInput;
	release_issue: ReleaseIssueInput;
	get_context: GetContextInput;
	undo: UndoInput;
	delete_issue: DeleteIssueInput;
};

type Handler<N extends McpToolName> = (
	input: Inputs[N],
	c: Call,
) => Promise<ToolReply>;

const iso = (ms: number): string => new Date(ms).toISOString();
const today = (ctx: Ctx): string => iso(ctx.now()).slice(0, 10);
const refOf = (r: { project?: { key: string }; task?: { number: number } }) =>
	`${r.project?.key ?? "?"}-${r.task?.number ?? 0}`;

/** Runs `fn` and, when it fails, says which item of the list it was. */
async function atItem<T>(index: number, fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (e) {
		if (e instanceof PulsoError)
			throw new PulsoError(e.code, e.message, { ...e.details, index });
		throw e;
	}
}

const resolve = (
	c: Call,
	refs: HumanRefs,
	fields?: Parameters<typeof resolveRefs>[4],
) => resolveRefs(c.ctx, c.actor, c.ws, refs, fields ?? {});

/** Ids of a list of people or labels (empty list: nothing to look up). */
async function idsOf(
	c: Call,
	kind: "people" | "labels",
	list: string[] | undefined,
	field: string,
): Promise<string[] | undefined> {
	if (!list || list.length === 0) return undefined;
	const r = await resolve(c, { [kind]: list }, { fields: { [kind]: field } });
	return r[kind];
}

/** The ids behind a task's compact form, read with the caller's rights. */
function namesFor(
	c: Call,
	tasks: { projectId: string }[],
	opts: { people?: boolean; labels?: boolean } = {},
): Promise<Names> {
	return loadNames(
		c.ctx,
		c.actor,
		c.ws,
		tasks.map((t) => t.projectId),
		c.locale,
		opts,
	);
}

async function searchIssues(input: SearchIssuesInput, c: Call) {
	const conditions: FilterCondition[] = [];
	const refs: HumanRefs = {};
	if (input.project !== undefined) refs.project = input.project;
	const category = input.status?.trim().toLowerCase();
	const byCategory = (STATUS_CATEGORIES as readonly string[]).includes(
		category ?? "",
	);
	if (input.status !== undefined && !byCategory) {
		if (input.project === undefined)
			throw new PulsoError(
				"validation",
				pick(
					c.locale,
					"Un estado por nombre necesita el proyecto: indica project. O filtra por categoría.",
					"A status name needs its project: pass project. Or filter by category.",
				),
				{ field: "status", valid: [...STATUS_CATEGORIES] },
			);
		refs.status = input.status;
	}
	if (input.assignee !== undefined) refs.people = [input.assignee];
	if (input.labels?.length) refs.labels = input.labels;
	const r = await resolve(c, refs, { fields: { people: "assignee" } });
	if (input.status !== undefined)
		conditions.push(
			byCategory
				? { field: "statusCategory", op: "is", values: [category ?? ""] }
				: { field: "status", op: "is", values: [r.statusId ?? ""] },
		);
	if (r.people)
		conditions.push({ field: "assignee", op: "is", values: r.people });
	if (r.labels) conditions.push({ field: "label", op: "is", values: r.labels });
	if (input.priority)
		conditions.push({ field: "priority", op: "is", values: [input.priority] });
	const page = await searchTasks(c.ctx, c.actor, {
		workspaceId: c.ws,
		...(r.project ? { projectId: r.project.id } : {}),
		filter: {
			conditions,
			...(input.query ? { q: input.query } : {}),
		},
		sort: { field: "updatedAt", dir: "desc" },
		today: today(c.ctx),
		...(input.dueBefore ? { dueBefore: input.dueBefore } : {}),
		...(input.cursor ? { cursor: input.cursor } : {}),
		limit: input.limit ?? 20,
	});
	const items = await withClaims(c.ctx.db, page.items, c.ctx.now());
	const names = await namesFor(c, items);
	const full = input.detail === "full";
	return respond(
		{
			total: page.total,
			items: items.map((t) => compactTask(t, names, full)),
			...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
		},
		c.locale,
		{ list: "items" },
	);
}

async function getIssue(input: GetIssueInput, c: Call) {
	const r = await resolve(
		c,
		{ task: input.issue },
		{ fields: { task: "issue" } },
	);
	const task = await getTaskById(c.ctx, c.actor, r.task?.id ?? "");
	const full = input.detail === "full";
	const names = await namesFor(c, [task]);
	const out = compactDetail(task, names, c.locale, full);
	if (full) {
		// The last 10 comments, oldest first, and the last 5 changes (ids to undo them).
		const comments = await listRecentComments(c.ctx, c.actor, task.id, 10);
		const feed = await listActivity(c.ctx, c.actor, task.id, { limit: 30 });
		const events = feed.items.flatMap((i) =>
			i.type === "event" ? [i.event] : [],
		);
		out.comments = comments.map((m) => ({
			author:
				(m.authorId && names.person.get(m.authorId)) ||
				(m.authorId ? names.unknown : null),
			at: iso(m.createdAt),
			body: clip(m.body, c.locale, {
				full: false,
				ask: pick(c.locale, "la web de Pulso", "the Pulso web app"),
			}),
		}));
		out.recentChanges = events.slice(0, 5).map((e) => ({
			id: e.id,
			kind: e.kind,
			at: iso(e.createdAt),
			via: e.clientName ?? e.via,
		}));
		if (task.createdBy)
			out.createdBy = names.person.get(task.createdBy) ?? names.unknown;
	}
	return respond(out, c.locale);
}

async function createIssue(input: CreateIssueInput, c: Call) {
	const inputs = [];
	for (const [i, it] of input.issues.entries())
		inputs.push(
			await atItem(i, async () => {
				const r = await resolve(
					c,
					{
						project: it.project,
						...(it.status ? { status: it.status } : {}),
						...(it.assignees?.length ? { people: it.assignees } : {}),
						...(it.labels?.length ? { labels: it.labels } : {}),
					},
					{ fields: { people: "assignees" } },
				);
				const parent = it.parent
					? (
							await resolve(
								c,
								{ task: it.parent },
								{ fields: { task: "parent" } },
							)
						).task
					: undefined;
				return {
					projectId: r.project?.id ?? "",
					title: it.title,
					...(it.description !== undefined
						? { description: it.description }
						: {}),
					...(r.statusId ? { statusId: r.statusId } : {}),
					...(it.priority ? { priority: it.priority } : {}),
					...(r.people ? { assigneeIds: r.people } : {}),
					...(r.labels ? { labelIds: r.labels } : {}),
					...(it.estimate !== undefined ? { estimate: it.estimate } : {}),
					...(it.startDate ? { startDate: it.startDate } : {}),
					...(it.dueDate ? { dueDate: it.dueDate } : {}),
					...(parent ? { parentId: parent.id } : {}),
				};
			}),
		);
	const made = await createTasks(c.ctx, c.actor, inputs, {
		fields: { assignees: "assignees" },
	});
	const names = await namesFor(c, made);
	return respond(
		{ created: made.map((t) => compactTask(t, names, false)) },
		c.locale,
		{ list: "created" },
	);
}

/** The core patch for the fields `update_issue` and `bulk_update` share. */
async function patchOf(
	input: BulkUpdateInput["changes"] & { title?: string; description?: string },
	c: Call,
	statusId: string | undefined,
): Promise<UpdateTaskInput> {
	const add = await idsOf(c, "people", input.addAssignees, "addAssignees");
	const remove = await idsOf(
		c,
		"people",
		input.removeAssignees,
		"removeAssignees",
	);
	const addLabels = await idsOf(c, "labels", input.addLabels, "addLabels");
	const removeLabels = await idsOf(
		c,
		"labels",
		input.removeLabels,
		"removeLabels",
	);
	let parentId: string | null | undefined;
	if (input.parent === null) parentId = null;
	else if (input.parent !== undefined)
		parentId = (
			await resolve(c, { task: input.parent }, { fields: { task: "parent" } })
		).task?.id;
	return {
		...(input.title !== undefined ? { title: input.title } : {}),
		...(input.description !== undefined
			? { description: input.description }
			: {}),
		...(statusId ? { statusId } : {}),
		...(input.priority ? { priority: input.priority } : {}),
		...(input.estimate !== undefined ? { estimate: input.estimate } : {}),
		...(input.startDate !== undefined ? { startDate: input.startDate } : {}),
		...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
		...(parentId !== undefined ? { parentId } : {}),
		...(add ? { addAssigneeIds: add } : {}),
		...(remove ? { removeAssigneeIds: remove } : {}),
		...(addLabels ? { addLabelIds: addLabels } : {}),
		...(removeLabels ? { removeLabelIds: removeLabels } : {}),
	};
}

async function updateIssue(input: UpdateIssueInput, c: Call) {
	const r = await resolve(
		c,
		{ task: input.issue, ...(input.status ? { status: input.status } : {}) },
		{ fields: { task: "issue" } },
	);
	const patch = await patchOf(input, c, r.statusId);
	const task = await updateTask(c.ctx, c.actor, r.task?.id ?? "", patch);
	const names = await namesFor(c, [task]);
	const { description: _omitted, ...out } = compactDetail(
		task,
		names,
		c.locale,
		false,
	);
	return respond(out, c.locale);
}

async function bulkUpdate(input: BulkUpdateInput, c: Call) {
	// A status name belongs to one project: it is looked up in the project of the first task.
	let statusId: string | undefined;
	if (input.changes.status) {
		const first = input.issues[0] ?? "";
		statusId = (
			await resolve(
				c,
				{ task: first, status: input.changes.status },
				{ fields: { task: "issues" } },
			)
		).statusId;
	}
	const patch = await patchOf(input.changes, c, statusId);
	const changed = await updateTasks(c.ctx, c.actor, input.issues, patch, {
		workspace: c.ws,
		fields: { assignees: "addAssignees" },
	});
	return respond(
		{ updated: changed.length, refs: changed.map((t) => t.ref) },
		c.locale,
		{ list: "refs" },
	);
}

async function addComment(input: AddCommentInput, c: Call) {
	const r = await resolve(
		c,
		{ task: input.issue },
		{ fields: { task: "issue" } },
	);
	const comment = await createComment(c.ctx, c.actor, r.task?.id ?? "", {
		body: input.body,
	});
	return respond({ commented: refOf(r), commentId: comment.id }, c.locale);
}

async function linkIssues(input: LinkIssuesInput, c: Call) {
	const a = await resolve(
		c,
		{ task: input.issue },
		{ fields: { task: "issue" } },
	);
	const b = await resolve(
		c,
		{ task: input.target },
		{ fields: { task: "target" } },
	);
	const text = `${refOf(a)} ${input.type} ${refOf(b)}`;
	if (!input.remove) {
		await addRelation(c.ctx, c.actor, a.task?.id ?? "", {
			type: input.type,
			taskId: b.task?.id ?? "",
		});
		return respond({ linked: text }, c.locale);
	}
	const detail = await getTaskById(c.ctx, c.actor, a.task?.id ?? "");
	const rel = detail.relations.find(
		(x) =>
			x.task.id === b.task?.id &&
			x.type === input.type &&
			(x.direction === "outgoing" || input.type === "relates"),
	);
	if (!rel)
		throw new PulsoError(
			"validation",
			pick(
				c.locale,
				`No hay un vínculo «${text}» que quitar`,
				`There is no link "${text}" to remove`,
			),
			{
				field: "type",
				valid: detail.relations.map((x) => `${x.type} ${x.task.ref}`),
			},
		);
	await removeRelation(c.ctx, c.actor, rel.id);
	return respond({ unlinked: text }, c.locale);
}

async function listProjectsTool(input: ListProjectsInput, c: Call) {
	const live = await listProjects(c.ctx, c.actor, c.ws);
	const archived = input.includeArchived
		? await listProjects(c.ctx, c.actor, c.ws, { archived: true })
		: [];
	const all = [...live, ...archived].sort((x, y) => x.key.localeCompare(y.key));
	const limit = input.limit ?? 20;
	const offset = decodeOffset(input.cursor);
	const page = all.slice(offset, offset + limit);
	const full = input.detail === "full";
	const projects = [];
	for (const p of page) {
		const row: Record<string, unknown> = { key: p.key, name: p.name };
		if (p.archivedAt !== null) row.archived = true;
		if (full)
			row.statuses = (await listStatuses(c.ctx, c.actor, p.id)).map(
				(s) => `${s.name} (${s.category})`,
			);
		projects.push(row);
	}
	const out: Record<string, unknown> = { total: all.length, projects };
	if (full)
		out.labels = (await listLabels(c.ctx, c.actor, c.ws)).map((l) => l.name);
	if (offset + limit < all.length)
		out.nextCursor = encodeOffset(offset + limit);
	return respond(out, c.locale, { list: "projects" });
}

async function myQueueTool(input: MyQueueInput, c: Call) {
	const r = input.project ? await resolve(c, { project: input.project }) : null;
	const page = await myQueue(c.ctx, c.actor, c.ws, {
		limit: input.limit ?? 20,
		...(input.cursor ? { cursor: input.cursor } : {}),
		...(r?.project ? { projectId: r.project.id } : {}),
	});
	const names = await namesFor(c, page.items);
	const full = input.detail === "full";
	return respond(
		{
			total: page.total,
			items: page.items.map((t: TaskSummaryDTO) => compactTask(t, names, full)),
			...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
		},
		c.locale,
		{ list: "items" },
	);
}

async function claimIssue(input: ClaimIssueInput, c: Call) {
	const r = await resolve(
		c,
		{ task: input.issue },
		{ fields: { task: "issue" } },
	);
	const claimed = await claimTask(c.ctx, c.actor, r.task?.id ?? "");
	return respond(
		{ ref: claimed.task.ref, claimedUntil: iso(claimed.expiresAt) },
		c.locale,
	);
}

async function releaseIssue(input: ReleaseIssueInput, c: Call) {
	const r = await resolve(
		c,
		{ task: input.issue },
		{ fields: { task: "issue" } },
	);
	const out = await releaseClaim(c.ctx, c.actor, r.task?.id ?? "");
	return respond({ ref: refOf(r), released: out.released }, c.locale);
}

async function getContextTool(input: GetContextInput, c: Call) {
	const session = c.actor.kind === "user" ? c.actor.agentSessionId : undefined;
	if (input.project !== undefined) {
		const out = await getContext(c.ctx, c.actor, input.project, {
			workspace: c.ws,
		});
		return respond(
			{
				project: { key: out.project.key, name: out.project.name },
				instructions: out.instructions,
				statuses: out.statuses.map((s) => ({
					name: s.name,
					category: s.category,
				})),
				labels: out.labels.map((l) => l.name),
				...(session ? { session } : {}),
			},
			c.locale,
		);
	}
	const [ws, me, projects] = await Promise.all([
		getWorkspace(c.ctx, c.actor, c.ws),
		requireUser(c.ctx.db, c.actor),
		listProjects(c.ctx, c.actor, c.ws),
	]);
	const scope =
		c.actor.kind === "user" ? (c.actor.token?.scope ?? "write") : "write";
	return respond(
		{
			workspace: ws.name,
			you: { name: me.name, scope },
			projects: projects.map((p) => ({ key: p.key, name: p.name })),
			...(session ? { session } : {}),
		},
		c.locale,
	);
}

async function undoTool(input: UndoInput, c: Call) {
	const out = await undoChanges(c.ctx, c.actor, {
		...(input.eventId !== undefined ? { eventId: input.eventId } : {}),
		...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
	});
	return respond(out as Record<string, unknown>, c.locale);
}

async function deleteIssue(input: DeleteIssueInput, c: Call) {
	const r = await resolve(
		c,
		{ task: input.issue },
		{ fields: { task: "issue" } },
	);
	await deleteTask(c.ctx, c.actor, r.task?.id ?? "");
	return respond({ deleted: refOf(r) }, c.locale);
}

interface Spec<N extends McpToolName> {
	description: string;
	write: boolean;
	destructive?: boolean;
	run: Handler<N>;
}

const SPECS: { [N in McpToolName]: Spec<N> } = {
	search_issues: {
		description:
			'Find tasks by text, status, assignee, labels, priority or due date, e.g. {"query":"login","assignee":"me","status":"started"}. Compact items; use cursor for more.',
		write: false,
		run: searchIssues,
	},
	get_issue: {
		description:
			'Read one task by reference, e.g. {"issue":"PUL-12"}. detail "full" adds the last 10 comments, recent changes and the whole description.',
		write: false,
		run: getIssue,
	},
	create_issue: {
		description:
			'Create 1 to 20 tasks in one call, e.g. {"issues":[{"project":"PUL","title":"Fix login","assignees":["me"],"labels":["bug"]}]}. All or nothing.',
		write: true,
		run: createIssue,
	},
	update_issue: {
		description:
			'Change one task, e.g. {"issue":"PUL-12","status":"In review","addAssignees":["ada@acme.com"],"dueDate":"2026-03-31"}.',
		write: true,
		run: updateIssue,
	},
	bulk_update: {
		description:
			'Apply the same changes to up to 100 tasks, e.g. {"issues":["PUL-1","PUL-2"],"changes":{"status":"Done"}}. All or nothing; a status name is looked up in the first task\'s project.',
		write: true,
		run: bulkUpdate,
	},
	add_comment: {
		description:
			'Comment on a task with Markdown, e.g. {"issue":"PUL-12","body":"Fixed in 2.1, please verify."}.',
		write: true,
		run: addComment,
	},
	link_issues: {
		description:
			'Link two tasks, e.g. {"issue":"PUL-12","target":"PUL-13","type":"blocks"}; add "remove":true to unlink.',
		write: true,
		run: linkIssues,
	},
	list_projects: {
		description:
			'List the projects you can read, e.g. {"detail":"full"} to include each project\'s statuses and the workspace labels.',
		write: false,
		run: listProjectsTool,
	},
	my_queue: {
		description:
			'Your open assigned tasks, most urgent first, e.g. {"project":"PUL"}. Start here when asked to "do my tasks".',
		write: false,
		run: myQueueTool,
	},
	claim_issue: {
		description:
			'Mark a task as yours for 30 minutes so other agents skip it, e.g. {"issue":"PUL-12"}. Fails and names the holder if someone else has it.',
		write: true,
		run: claimIssue,
	},
	release_issue: {
		description: 'Give up your claim on a task, e.g. {"issue":"PUL-12"}.',
		write: true,
		run: releaseIssue,
	},
	get_context: {
		description:
			'Statuses, labels and the project\'s agent instructions, e.g. {"project":"PUL"}; without project, an overview of your workspace and your session id.',
		write: false,
		run: getContextTool,
	},
	undo: {
		description:
			'Undo one change, e.g. {"eventId":"..."} (ids are in get_issue detail "full"), or everything this session did, e.g. {"sessionId":"..."} (from get_context).',
		write: true,
		run: undoTool,
	},
	delete_issue: {
		description:
			'Delete a task, e.g. {"issue":"PUL-12"}. Only offered when the workspace allows agents to delete.',
		write: true,
		destructive: true,
		run: deleteIssue,
	},
};

/** Tools that change things: hidden from a read token, which gets a permission error if it calls one. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set(
	(Object.keys(SPECS) as McpToolName[]).filter((n) => SPECS[n].write),
);

export interface ToolHandles {
	delete: RegisteredTool;
}

interface Extra {
	authInfo?: { extra?: Record<string, unknown> };
}

/** Registers every tool on a session's server. Write tools stay hidden for a read token. */
export function registerTools(
	server: McpServer,
	env: {
		ctx: Ctx;
		limiter: RateLimiter;
		sessionKey: string;
		/** Told the name of every tool a client calls (for "Probar conexión"). */
		onCall?: (tool: string) => void;
	},
	scope: "read" | "write",
): ToolHandles {
	const handles: Partial<Record<McpToolName, RegisteredTool>> = {};
	for (const name of Object.keys(SPECS) as McpToolName[]) {
		const spec = SPECS[name] as Spec<McpToolName>;
		const tool = server.registerTool(
			name,
			{
				description: spec.description,
				inputSchema: MCP_TOOL_INPUTS[name] as never,
				annotations: {
					readOnlyHint: !spec.write,
					destructiveHint: spec.destructive === true,
					openWorldHint: false,
				},
			},
			(async (input: Inputs[McpToolName], extra: Extra) => {
				const actor = extra.authInfo?.extra?.actor as Actor | undefined;
				if (actor?.kind !== "user" || !actor.token)
					return failure(
						errorText(
							new PulsoError("unauthenticated", "Inicia sesión para continuar"),
							"es",
						),
					);
				let locale: McpLocale = "es";
				try {
					locale =
						(await requireUser(env.ctx.db, actor)).locale === "en"
							? "en"
							: "es";
					env.limiter.hit(env.sessionKey);
					env.onCall?.(name);
					const call: Call = {
						ctx: env.ctx,
						actor,
						ws: actor.token.workspaceId,
						locale,
					};
					return await (spec.run as Handler<McpToolName>)(input, call);
				} catch (err) {
					if (!(err instanceof PulsoError))
						env.ctx.log.warn(`MCP tool ${name} failed unexpectedly`);
					return failure(errorText(err, locale));
				}
			}) as never,
		);
		if (spec.write && scope === "read") tool.disable();
		handles[name] = tool;
	}
	const del = handles.delete_issue;
	if (!del) throw new Error("delete_issue is not registered");
	del.disable();
	return { delete: del };
}
