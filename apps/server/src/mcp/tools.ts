import {
	type Actor,
	addAttachment,
	addRelation,
	appNameOf,
	type Ctx,
	claimTask,
	closeCycle,
	createComment,
	createCycle,
	createLabel,
	createMilestone,
	createTasks,
	currentTokenActor,
	deleteComment,
	deleteTask,
	findDeletedTask,
	getAttachmentContent,
	getContext,
	getCycle as getCycleById,
	getTaskById,
	getWorkspace,
	type HumanRefs,
	listActivity,
	listCustomFields,
	listLabels,
	listMilestones,
	listNotifications,
	listProjects,
	listRecentComments,
	listStatuses,
	listTemplates,
	MAX_CYCLE_EDGES,
	markNotifications,
	moveTask,
	myQueue,
	releaseClaim,
	removeRelation,
	requireUser,
	resolveRefs,
	restoreTask,
	schema,
	searchTasks,
	setReaction,
	templateDefaults,
	undo as undoChanges,
	updateComment,
	updateCycle,
	updateLabel,
	updateMilestone,
	updateTask,
	updateTasks,
	withClaims,
} from "@cactusdeck/pulso-core";
import {
	type AddCommentInput,
	type AttachFileInput,
	type BulkUpdateInput,
	type ClaimIssueInput,
	type CreateIssueInput,
	type CustomFieldDTO,
	type CycleDTO,
	DEFAULT_LOCALE,
	type DeleteCommentInput,
	type DeleteIssueInput,
	type EditCommentInput,
	type EditCycleInput,
	type EditLabelInput,
	type EditMilestoneInput,
	type FieldValuesInput,
	type FilterCondition,
	type GetActivityInput,
	type GetAttachmentInput,
	type GetContextInput,
	type GetCycleInput,
	type GetIssueInput,
	type LinkIssuesInput,
	type ListInboxInput,
	type ListProjectsInput,
	type MarkReadInput,
	MCP_ATTACH_MAX_BYTES,
	MCP_TOOL_INPUTS,
	type McpToolName,
	type MilestoneDTO,
	type MoveIssueInput,
	type MoveTaskInput,
	type MyQueueInput,
	type NewCycleInput,
	type NewLabelInput,
	type NewMilestoneInput,
	normalizeSearch,
	PulsoError,
	type ReactInput,
	type ReleaseIssueInput,
	type RestoreIssueInput,
	type SearchIssuesInput,
	type SearchIssuesSort,
	STATUS_CATEGORIES,
	type TaskSort,
	type TaskSummaryDTO,
	type UndoInput,
	type UpdateIssueInput,
	type UpdateTaskInput,
	unauthenticated,
	withDetails,
} from "@cactusdeck/pulso-shared";
import type {
	McpServer,
	RegisteredTool,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { eq } from "drizzle-orm";
import { todayIn } from "../cycleJobs";
import type { ExtensionCall } from "../extensions/host";
import type { Intake } from "../intake";
import type { RateLimiter } from "../rateLimit";
import {
	clip,
	compactActivity,
	compactDetail,
	compactNotice,
	compactTask,
	decodeOffset,
	encodeOffset,
	errorText,
	failure,
	MCP_FULL_TEXT_MAX,
	type McpLocale,
	type Names,
	pick,
	respond,
	type ToolReply,
	warningLines,
	warningsField,
} from "./format";
import {
	assertTokenWorks,
	heldBack,
	ModuleFailed,
	runModuleTool,
	sessionModuleTools,
	type ToolHost,
} from "./moduleTools";
import { loadNames } from "./names";
import {
	deleteNotAllowed,
	invalidArguments,
	readOnlyToken,
	unknownTool,
} from "./refusals";
import { CANCELLED } from "./settle";

/** What a tool call knows: the services' context, who is calling and in which language to answer. */
export interface Call {
	ctx: Ctx;
	actor: Actor;
	/** The workspace of the token. */
	ws: string;
	locale: McpLocale;
	/** `PULSO_TIMEZONE`: the zone whose calendar day is "today". */
	timeZone: string;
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
	move_issue: MoveIssueInput;
	restore_issue: RestoreIssueInput;
	update_comment: EditCommentInput;
	delete_comment: DeleteCommentInput;
	react: ReactInput;
	create_label: NewLabelInput;
	update_label: EditLabelInput;
	list_inbox: ListInboxInput;
	mark_read: MarkReadInput;
	get_activity: GetActivityInput;
	attach_file: AttachFileInput;
	get_attachment: GetAttachmentInput;
	get_cycle: GetCycleInput;
	create_cycle: NewCycleInput;
	update_cycle: EditCycleInput;
	create_milestone: NewMilestoneInput;
	update_milestone: EditMilestoneInput;
};

type Handler<N extends McpToolName> = (
	input: Inputs[N],
	c: Call,
) => Promise<ToolReply>;

const iso = (ms: number): string => new Date(ms).toISOString();
/** The caller's day: the server's `PULSO_TIMEZONE` calendar day, not plain UTC. */
const today = (c: Call): string => todayIn(c.timeZone, c.ctx.now());
const refOf = (r: { project?: { key: string }; task?: { number: number } }) =>
	`${r.project?.key ?? "?"}-${r.task?.number ?? 0}`;

/** Runs `fn` and, when it fails, says which item of the list it was. */
async function atItem<T>(index: number, fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (e) {
		if (e instanceof PulsoError) throw withDetails(e, { index });
		throw e;
	}
}

const resolve = (
	c: Call,
	refs: HumanRefs,
	opts?: Parameters<typeof resolveRefs>[4],
) => resolveRefs(c.ctx, c.actor, c.ws, refs, { today: today(c), ...opts });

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
async function namesFor(
	c: Call,
	tasks: {
		projectId: string;
		epicId?: string | null;
		epic?: { ref: string } | null;
		parentEpicId?: string | null;
		cycleId?: string | null;
		milestoneId?: string | null;
	}[],
	opts: { people?: boolean; labels?: boolean } = {},
): Promise<Names> {
	const names = await loadNames(
		c.ctx,
		c.actor,
		c.ws,
		tasks.map((t) => t.projectId),
		c.locale,
		{
			...opts,
			// A detail already carries its epic's reference; a summary (and a parent's epic) needs a lookup.
			...(tasks.some((t) => t.cycleId) ? { cycleDay: today(c) } : {}),
			...(tasks.some((t) => t.milestoneId) ? { milestones: true } : {}),
			epicIds: tasks.flatMap((t) => [
				...(t.epicId && !t.epic ? [t.epicId] : []),
				...(!t.epicId && t.parentEpicId ? [t.parentEpicId] : []),
			]),
		},
	);
	for (const t of tasks)
		if (t.epicId && t.epic) names.epic.set(t.epicId, t.epic.ref);
	return names;
}

/** The custom fields of a task's project, read only when the task has values to name. */
async function defsOf(
	c: Call,
	task: { projectId: string; fields: Record<string, unknown> },
): Promise<CustomFieldDTO[]> {
	return Object.keys(task.fields).length === 0
		? []
		: listCustomFields(c.ctx, c.actor, task.projectId);
}

/** The project's custom fields as an agent reads them: name, type and, for a select, its options. */
const fieldLine = (f: CustomFieldDTO) => ({
	name: f.name,
	type: f.kind,
	...(f.kind === "select" ? { options: f.options.map((o) => o.name) } : {}),
});

/** The names of a project's templates. */
async function templateNames(c: Call, projectId: string): Promise<string[]> {
	return (await listTemplates(c.ctx, c.actor, projectId)).map((t) => t.name);
}

/** `cf:<fieldId>` conditions for select and person fields given by name (a value or a list of values). */
async function fieldConditions(
	c: Call,
	projectId: string | undefined,
	fields: NonNullable<SearchIssuesInput["fields"]>,
): Promise<FilterCondition[]> {
	if (!projectId)
		throw new PulsoError(
			"validation",
			pick(
				c.locale,
				"Filtrar por campos necesita el proyecto: indica project.",
				"Filtering by fields needs its project: pass project.",
			),
			{ field: "fields", valid: [] },
		);
	const defs = await listCustomFields(c.ctx, c.actor, projectId);
	const conditions: FilterCondition[] = [];
	for (const [name, given] of Object.entries(fields)) {
		const wantedName = normalizeSearch(name);
		const known = defs.find(
			(d) => d.id === name || normalizeSearch(d.name) === wantedName,
		);
		if (known && known.kind !== "select" && known.kind !== "person")
			throw new PulsoError(
				"validation",
				pick(
					c.locale,
					`El campo «${known.name}» no se puede filtrar: solo los de selección y persona`,
					`Field "${known.name}" cannot be filtered: only select and person fields`,
				),
				{
					field: `fields.${known.name}`,
					valid: defs
						.filter((d) => d.kind === "select" || d.kind === "person")
						.map((d) => d.name),
				},
			);
		const values: string[] = [];
		let fieldId = known?.id;
		for (const value of Array.isArray(given) ? given : [given]) {
			// An unknown field or value fails here, listing the valid ones.
			const r = await resolve(c, {
				project: projectId,
				fields: { [name]: value },
			});
			const [id, resolved] = Object.entries(r.fields ?? {})[0] ?? [];
			fieldId = id ?? fieldId;
			if (typeof resolved === "string" && !values.includes(resolved))
				values.push(resolved);
		}
		if (fieldId && values.length > 0)
			conditions.push({ field: `cf:${fieldId}`, op: "is", values });
	}
	return conditions;
}

/** What each `search_issues` sort means for `searchTasks`. */
const ISSUE_SORTS: Record<SearchIssuesSort, TaskSort> = {
	rank: { field: "rank", dir: "asc" },
	updated: { field: "updatedAt", dir: "desc" },
	due: { field: "dueDate", dir: "asc" },
	priority: { field: "priority", dir: "asc" },
	created: { field: "createdAt", dir: "desc" },
};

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
	if (input.epic !== undefined) refs.epic = input.epic;
	if (input.cycle !== undefined) refs.cycle = input.cycle;
	if (input.milestone !== undefined) refs.milestone = input.milestone;
	const r = await resolve(c, refs, {
		fields: { people: "assignee" },
		cycleFor: "filter",
	});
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
	if (input.type)
		conditions.push({ field: "type", op: "is", values: [input.type] });
	if (input.epic !== undefined)
		conditions.push({
			field: "epic",
			op: "is",
			values: [r.epicId ?? "none"],
		});
	if (r.cycleFilter !== undefined)
		conditions.push({ field: "cycle", op: "is", values: [r.cycleFilter] });
	if (input.milestone !== undefined)
		conditions.push({
			field: "milestone",
			op: "is",
			values: [r.milestoneId ?? "none"],
		});
	if (input.fields && Object.keys(input.fields).length > 0)
		conditions.push(...(await fieldConditions(c, r.project?.id, input.fields)));
	const page = await searchTasks(c.ctx, c.actor, {
		workspaceId: c.ws,
		...(r.project ? { projectId: r.project.id } : {}),
		filter: {
			conditions,
			...(input.query ? { q: input.query } : {}),
		},
		sort: ISSUE_SORTS[input.sort ?? "updated"],
		today: today(c),
		...(input.dueBefore ? { dueBefore: input.dueBefore } : {}),
		...(input.dueAfter ? { dueAfter: input.dueAfter } : {}),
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
	const out = compactDetail(task, names, c.locale, full, await defsOf(c, task));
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
			id: m.id,
			at: iso(m.createdAt),
			body: clip(m.body, c.locale, {
				full: false,
				ask: pick(
					c.locale,
					`la web de ${appNameOf(c.ctx)}`,
					`the ${appNameOf(c.ctx)} web app`,
				),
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

/** The template of a project by name (case and accents ignored); an unknown one lists the valid names. */
async function findTemplate(c: Call, projectId: string, name: string) {
	const all = await listTemplates(c.ctx, c.actor, projectId);
	const wanted = normalizeSearch(name);
	const hit = all.find((t) => normalizeSearch(t.name) === wanted);
	if (hit) return hit;
	throw new PulsoError(
		"validation",
		pick(
			c.locale,
			`No encontramos la plantilla «${name}» en este proyecto`,
			`No template "${name}" in this project`,
		),
		{ field: "template", valid: all.map((t) => t.name) },
	);
}

async function createIssue(input: CreateIssueInput, c: Call) {
	const inputs = [];
	const dropped: { item: number; kind: string; id: string }[] = [];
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
						...(it.epic !== undefined ? { epic: it.epic } : {}),
						...(it.cycle !== undefined ? { cycle: it.cycle } : {}),
						...(it.milestone !== undefined ? { milestone: it.milestone } : {}),
						...(it.fields ? { fields: it.fields } : {}),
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
				const projectId = r.project?.id ?? "";
				// The template gives default values; whatever the call passes wins.
				const tpl = it.template
					? await findTemplate(c, projectId, it.template)
					: undefined;
				const defaults = tpl ? templateDefaults(tpl) : {};
				for (const d of tpl?.dropped ?? []) dropped.push({ item: i + 1, ...d });
				const fields = { ...defaults.fields, ...r.fields };
				return {
					...defaults,
					projectId,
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
					...(it.type ? { type: it.type } : {}),
					...(r.epicId !== undefined ? { epicId: r.epicId } : {}),
					...(r.cycleId !== undefined ? { cycleId: r.cycleId } : {}),
					...(r.milestoneId !== undefined
						? { milestoneId: r.milestoneId }
						: {}),
					...(Object.keys(fields).length > 0 ? { fields } : {}),
				};
			}),
		);
	const made = await createTasks(c.ctx, c.actor, inputs, {
		fields: { assignees: "assignees" },
	});
	const names = await namesFor(c, made);
	return respond(
		{
			created: made.map((t) => compactTask(t, names, false)),
			...warningsField(warningLines(made, names, c.locale)),
			...(dropped.length > 0 ? { dropped } : {}),
		},
		c.locale,
		{ list: "created" },
	);
}

/** The core patch for the fields `update_issue` and `bulk_update` share. */
async function patchOf(
	input: BulkUpdateInput["changes"] & { title?: string; description?: string },
	c: Call,
	statusId: string | undefined,
	extra: {
		epicId?: string | null;
		cycleId?: string | null;
		milestoneId?: string | null;
		fields?: FieldValuesInput;
	} = {},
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
		...(input.type ? { type: input.type } : {}),
		...(extra.epicId !== undefined ? { epicId: extra.epicId } : {}),
		...(extra.cycleId !== undefined ? { cycleId: extra.cycleId } : {}),
		...(extra.milestoneId !== undefined
			? { milestoneId: extra.milestoneId }
			: {}),
		...(extra.fields ? { fields: extra.fields } : {}),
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
		{
			task: input.issue,
			...(input.status ? { status: input.status } : {}),
			...(input.epic !== undefined ? { epic: input.epic } : {}),
			...(input.cycle !== undefined ? { cycle: input.cycle } : {}),
			...(input.milestone !== undefined ? { milestone: input.milestone } : {}),
			...(input.fields ? { fields: input.fields } : {}),
		},
		{ fields: { task: "issue" } },
	);
	const patch = await patchOf(input, c, r.statusId, {
		...(r.epicId !== undefined ? { epicId: r.epicId } : {}),
		...(r.cycleId !== undefined ? { cycleId: r.cycleId } : {}),
		...(r.milestoneId !== undefined ? { milestoneId: r.milestoneId } : {}),
		...(r.fields ? { fields: r.fields } : {}),
	});
	const task = await updateTask(c.ctx, c.actor, r.task?.id ?? "", patch);
	const names = await namesFor(c, [task]);
	const { description: _omitted, ...out } = compactDetail(
		task,
		names,
		c.locale,
		false,
		await defsOf(c, task),
	);
	return respond(
		{ ...out, ...warningsField(warningLines([task], names, c.locale)) },
		c.locale,
	);
}

/** Field names resolve in each task's own project: its ids, its options. A failure names the first task of that project. */
async function fieldsPerProject(
	c: Call,
	issues: string[],
	fields: Record<string, unknown>,
): Promise<Record<string, FieldValuesInput>> {
	const out: Record<string, FieldValuesInput> = {};
	const done = new Set<string>();
	for (const ref of issues) {
		const task = (
			await resolve(c, { task: ref }, { fields: { task: "issues" } })
		).task;
		if (!task || done.has(task.projectId)) continue;
		done.add(task.projectId);
		try {
			const r = await resolve(c, { task: ref, fields });
			if (r.fields) out[task.projectId] = r.fields;
		} catch (e) {
			if (e instanceof PulsoError) throw withDetails(e, { task: ref });
			throw e;
		}
	}
	return out;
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
	// An epic is one task; its project is checked by core against each task.
	const epicId =
		input.changes.epic !== undefined
			? (await resolve(c, { epic: input.changes.epic })).epicId
			: undefined;
	// A cycle belongs to one project: it is looked up in the project of the first task.
	const cycleId =
		input.changes.cycle !== undefined
			? (
					await resolve(
						c,
						{ task: input.issues[0] ?? "", cycle: input.changes.cycle },
						{ fields: { task: "issues" } },
					)
				).cycleId
			: undefined;
	const milestoneId =
		input.changes.milestone !== undefined
			? (await resolve(c, { milestone: input.changes.milestone })).milestoneId
			: undefined;
	const fieldsByProject = input.changes.fields
		? await fieldsPerProject(c, input.issues, input.changes.fields)
		: undefined;
	// The patch must say it changes fields; core swaps in each project's own ids.
	const sample = fieldsByProject && Object.values(fieldsByProject)[0];
	const patch = await patchOf(input.changes, c, statusId, {
		...(epicId !== undefined ? { epicId } : {}),
		...(cycleId !== undefined ? { cycleId } : {}),
		...(milestoneId !== undefined ? { milestoneId } : {}),
		...(sample ? { fields: sample } : {}),
	});
	const changed = await updateTasks(c.ctx, c.actor, input.issues, patch, {
		workspace: c.ws,
		fields: { assignees: "addAssignees" },
		...(fieldsByProject ? { fieldsByProject } : {}),
	});
	const lines = warningLines(
		changed,
		await namesFor(c, changed, { people: false, labels: false }),
		c.locale,
	);
	return respond(
		{
			updated: changed.length,
			refs: changed.map((t) => t.ref),
			...warningsField(lines),
		},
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
		try {
			await addRelation(c.ctx, c.actor, a.task?.id ?? "", {
				type: input.type,
				taskId: b.task?.id ?? "",
			});
		} catch (e) {
			if (
				e instanceof PulsoError &&
				e.code === "conflict" &&
				e.details?.limit === MAX_CYCLE_EDGES
			)
				// The chain is too long to be sure the link closes no cycle.
				throw new PulsoError(
					"conflict",
					pick(
						c.locale,
						`Hay demasiadas dependencias encadenadas (más de 5.000) para comprobar que este bloqueo no cierre un ciclo: quita alguna (link_issues con remove: true) antes de añadir esta`,
						`There are too many chained dependencies (more than 5,000) to check that this block closes no cycle: remove some (link_issues with remove: true) before adding this one`,
					),
					{ ...e.details, field: "target" },
				);
			const path = e instanceof PulsoError ? e.details?.path : undefined;
			if (!(e instanceof PulsoError) || !Array.isArray(path)) throw e;
			// A blocking cycle: say which links form it and how to break it.
			const chain = (hidden: string) =>
				path.map((n) => (n === null ? hidden : String(n))).join(" → ");
			throw new PulsoError(
				"conflict",
				pick(
					c.locale,
					`Eso crearía un ciclo de bloqueos: ${chain("(tareas ocultas)")}. Quita uno de los bloqueos que sí ves (link_issues con remove: true), bloquea en el otro sentido o pide a alguien con acceso que revise los demás`,
					`That would create a blocking cycle: ${chain("(hidden tasks)")}. Remove one of the blocks you can see (link_issues with remove: true), block in the other direction, or ask someone with access to review the rest`,
				),
				{ ...e.details, field: "target" },
			);
		}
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
		if (full) {
			row.statuses = (await listStatuses(c.ctx, c.actor, p.id)).map(
				(s) =>
					`${s.name} (${s.category})${
						s.wipLimit === null ? "" : ` wip ${s.taskCount}/${s.wipLimit}`
					}`,
			);
			const fields = await listCustomFields(c.ctx, c.actor, p.id);
			if (fields.length > 0) row.fields = fields.map(fieldLine);
			const templates = await templateNames(c, p.id);
			if (templates.length > 0) row.templates = templates;
		}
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
			today: today(c),
		});
		const [fields, templates] = await Promise.all([
			listCustomFields(c.ctx, c.actor, out.project.id),
			templateNames(c, out.project.id),
		]);
		return respond(
			{
				project: { key: out.project.key, name: out.project.name },
				instructions: out.instructions,
				statuses: out.statuses.map((s) => ({
					name: s.name,
					category: s.category,
					...(s.wipLimit === null
						? {}
						: { wip: { count: s.taskCount, limit: s.wipLimit } }),
				})),
				labels: out.labels.map((l) => l.name),
				// Off: people do not plan with cycles here (the web hides them and its backlog ignores them).
				cyclesEnabled: out.cyclesEnabled,
				...(fields.length > 0 ? { fields: fields.map(fieldLine) } : {}),
				...(templates.length > 0 ? { templates } : {}),
				...(out.cycles
					? {
							cycle: {
								...(out.cycles.current
									? {
											current: {
												...cycleRef(out.cycles.current),
												end: out.cycles.current.endDate,
												percent: out.cycles.current.progress.percent,
											},
										}
									: {}),
								...(out.cycles.next
									? {
											next: {
												...cycleRef(out.cycles.next),
												start: out.cycles.next.startDate,
											},
										}
									: {}),
							},
						}
					: {}),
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
	// A guest does not see milestones: the key is left out, not empty.
	const open = await listMilestones(c.ctx, c.actor, c.ws).catch((e) => {
		if (e instanceof PulsoError && e.code === "not_found") return null;
		throw e;
	});
	return respond(
		{
			workspace: ws.name,
			you: { name: me.name, scope },
			projects: projects.map((p) => ({ key: p.key, name: p.name })),
			...(open && open.length > 0
				? {
						milestones: open.slice(0, MILESTONES_IN_CONTEXT).map((m) => ({
							name: m.name,
							...(m.targetDate ? { target: m.targetDate } : {}),
							percent: m.progress.percent,
						})),
					}
				: {}),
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

async function moveIssue(input: MoveIssueInput, c: Call) {
	const places = ["before", "after", "position"] as const;
	const given = places.filter((k) => input[k] !== undefined);
	if (given.length > 1)
		throw new PulsoError(
			"validation",
			pick(
				c.locale,
				"Usa solo una de before, after o position",
				"Use only one of before, after or position",
			),
			{ field: given.join(", "), valid: [...places] },
		);
	if (input.status === undefined && given.length === 0)
		throw new PulsoError(
			"validation",
			pick(
				c.locale,
				"Indica status o una posición (before, after o position)",
				"Give a status or a position (before, after or position)",
			),
			{ field: "status", valid: ["status", ...places] },
		);
	const r = await resolve(
		c,
		{ task: input.issue, ...(input.status ? { status: input.status } : {}) },
		{ fields: { task: "issue" } },
	);
	const neighbour = async (ref: string, field: "before" | "after") =>
		(await resolve(c, { task: ref }, { fields: { task: field } })).task?.id;
	const move: MoveTaskInput = {
		...(r.statusId ? { statusId: r.statusId } : {}),
		...(input.before
			? { beforeTaskId: (await neighbour(input.before, "before")) ?? "" }
			: {}),
		...(input.after
			? { afterTaskId: (await neighbour(input.after, "after")) ?? null }
			: {}),
		...(input.position === "top" ? { atStart: true as const } : {}),
		...(input.position === "bottom" ? { atEnd: true as const } : {}),
	};
	const moved = await moveTask(c.ctx, c.actor, r.task?.id ?? "", move);
	const names = await namesFor(c, [moved]);
	return respond(
		{
			...compactTask(moved, names, false),
			...warningsField(warningLines([moved], names, c.locale)),
		},
		c.locale,
	);
}

async function restoreIssue(input: RestoreIssueInput, c: Call) {
	const found = await findDeletedTask(c.ctx, c.actor, c.ws, input.issue);
	const task = await restoreTask(c.ctx, c.actor, found.id);
	const names = await namesFor(c, [task]);
	const { description: _omitted, ...out } = compactDetail(
		task,
		names,
		c.locale,
		false,
		await defsOf(c, task),
	);
	return respond(out, c.locale);
}

async function updateCommentTool(input: EditCommentInput, c: Call) {
	const done = await updateComment(c.ctx, c.actor, input.comment, {
		body: input.body,
	});
	return respond({ commentId: done.id, edited: true }, c.locale);
}

async function deleteCommentTool(input: DeleteCommentInput, c: Call) {
	await deleteComment(c.ctx, c.actor, input.comment);
	return respond({ deleted: input.comment }, c.locale);
}

async function reactTool(input: ReactInput, c: Call) {
	const done = await setReaction(
		c.ctx,
		c.actor,
		input.comment,
		input.emoji,
		input.on ?? true,
	);
	const me = c.actor.kind === "user" ? c.actor.userId : "";
	return respond(
		{
			commentId: done.id,
			reactions: done.reactions.map((x) => ({
				emoji: x.reaction,
				count: x.userIds.length,
				...(x.userIds.includes(me) ? { you: true } : {}),
			})),
		},
		c.locale,
	);
}

async function createLabelTool(input: NewLabelInput, c: Call) {
	const label = await createLabel(c.ctx, c.actor, c.ws, {
		name: input.name,
		color: input.color ?? "gray",
	});
	return respond(
		{ id: label.id, name: label.name, color: label.color },
		c.locale,
	);
}

async function updateLabelTool(input: EditLabelInput, c: Call) {
	const [id] = (await idsOf(c, "labels", [input.label], "label")) ?? [];
	const label = await updateLabel(c.ctx, c.actor, id ?? "", {
		...(input.name !== undefined ? { name: input.name } : {}),
		...(input.color !== undefined ? { color: input.color } : {}),
	});
	return respond(
		{ id: label.id, name: label.name, color: label.color },
		c.locale,
	);
}

const INBOX_PAGE = 20;
const ACTIVITY_PAGE = 30;

async function listInbox(input: ListInboxInput, c: Call) {
	const page = await listNotifications(c.ctx, c.actor, c.ws, {
		unread: input.unread_only ?? true,
		limit: INBOX_PAGE,
		...(input.cursor ? { cursor: input.cursor } : {}),
	});
	return respond(
		{
			unread: page.unread,
			items: page.items.map(compactNotice),
			...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
		},
		c.locale,
		{ list: "items" },
	);
}

async function markRead(input: MarkReadInput, c: Call) {
	const given = (["ids", "all"] as const).filter((k) => input[k] !== undefined);
	if (given.length !== 1)
		throw new PulsoError(
			"validation",
			pick(
				c.locale,
				"Indica exactamente uno de ids o all",
				"Give exactly one of ids or all",
			),
			{
				field: given.length === 0 ? "ids" : given.join(", "),
				valid: ["ids", "all"],
			},
		);
	// Ids that are not the caller's are ignored by the service, so the answer never says whether they exist.
	const done = await markNotifications(
		c.ctx,
		c.actor,
		c.ws,
		input.ids ? { ids: [...new Set(input.ids)] } : { all: true },
	);
	return respond({ unread: done.unread }, c.locale);
}

async function getActivity(input: GetActivityInput, c: Call) {
	const r = await resolve(
		c,
		{ task: input.issue },
		{ fields: { task: "issue" } },
	);
	const task = await getTaskById(c.ctx, c.actor, r.task?.id ?? "");
	const page = await listActivity(c.ctx, c.actor, task.id, {
		limit: ACTIVITY_PAGE,
		...(input.cursor ? { cursor: input.cursor } : {}),
	});
	const names = await namesFor(c, [task], { labels: false });
	return respond(
		{
			issue: task.ref,
			items: page.items.map((i) =>
				compactActivity(i, names, c.locale, appNameOf(c.ctx)),
			),
			...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
		},
		c.locale,
		{ list: "items" },
	);
}

const BASE64 =
	/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const FILE_TYPES: Record<string, string> = {
	txt: "text/plain",
	log: "text/plain",
	md: "text/markdown",
	csv: "text/csv",
	json: "application/json",
	pdf: "application/pdf",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
};

const typeOfName = (name: string): string | undefined =>
	FILE_TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];

/** The bytes of `text` or `base64` (exactly one), at most 1 MiB; the server decodes, core never sees base64. */
function bytesOf(input: AttachFileInput, c: Call): Uint8Array {
	const bad = (message: [string, string], field: string, valid?: string[]) =>
		new PulsoError("validation", pick(c.locale, message[0], message[1]), {
			field,
			...(valid ? { valid } : {}),
		});
	const given = (["text", "base64"] as const).filter(
		(k) => input[k] !== undefined,
	);
	if (given.length !== 1)
		throw bad(
			[
				"Indica exactamente uno de text o base64",
				"Give exactly one of text or base64",
			],
			given.length === 0 ? "text" : given.join(", "),
			["text", "base64"],
		);
	let data: Uint8Array;
	if (input.text !== undefined) data = new TextEncoder().encode(input.text);
	else {
		const compact = (input.base64 ?? "").replace(/\s+/g, "");
		if (!BASE64.test(compact))
			throw bad(
				[
					"El valor de base64 no es base64 estándar válido (con relleno =)",
					"The base64 value is not valid standard base64 (with = padding)",
				],
				"base64",
			);
		data = Buffer.from(compact, "base64");
	}
	if (data.length === 0)
		throw bad(
			["El archivo está vacío", "The file is empty"],
			given[0] ?? "text",
		);
	if (data.length > MCP_ATTACH_MAX_BYTES)
		throw bad(
			[
				`El archivo pesa ${data.length} bytes y el máximo es 1 MiB (${MCP_ATTACH_MAX_BYTES})`,
				`The file is ${data.length} bytes and the maximum is 1 MiB (${MCP_ATTACH_MAX_BYTES})`,
			],
			given[0] ?? "text",
		);
	return data;
}

async function attachFile(input: AttachFileInput, c: Call) {
	const data = bytesOf(input, c);
	const r = await resolve(
		c,
		{ task: input.issue },
		{ fields: { task: "issue" } },
	);
	const known = typeOfName(input.name);
	const contentType =
		known ??
		(input.text !== undefined ? "text/plain" : "application/octet-stream");
	const done = await addAttachment(
		c.ctx,
		c.actor,
		r.task?.id ?? "",
		{ name: input.name, contentType },
		data,
	);
	return respond(
		{
			id: done.id,
			issue: refOf(r),
			name: done.name,
			contentType: done.contentType,
			size: done.size,
		},
		c.locale,
	);
}

/** Types an agent can read as text: text/*, JSON, CSV and Markdown. */
const isReadable = (type: string): boolean =>
	type.startsWith("text/") ||
	type.includes("json") ||
	type.includes("csv") ||
	type.includes("markdown");

async function getAttachment(input: GetAttachmentInput, c: Call) {
	const { attachment, body } = await getAttachmentContent(
		c.ctx,
		c.actor,
		input.attachment,
	);
	const meta = {
		id: attachment.id,
		name: attachment.name,
		contentType: attachment.contentType,
		size: attachment.size,
	};
	let text: string | null = null;
	if (
		isReadable(attachment.contentType) &&
		attachment.size <= MCP_FULL_TEXT_MAX
	) {
		const reader = body.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;
		try {
			for (;;) {
				const part = await reader.read();
				if (part.done) break;
				if (part.value) {
					total += part.value.length;
					// The stored size is trusted, but never read past it.
					if (total > MCP_FULL_TEXT_MAX) break;
					chunks.push(part.value);
				}
			}
		} finally {
			await reader.cancel().catch(() => {});
		}
		if (total <= MCP_FULL_TEXT_MAX) {
			const all = new Uint8Array(total);
			let at = 0;
			for (const ch of chunks) {
				all.set(ch, at);
				at += ch.length;
			}
			try {
				text = new TextDecoder("utf-8", { fatal: true }).decode(all);
			} catch {
				text = null;
			}
		}
	} else await body.cancel().catch(() => {});
	if (text !== null) return respond({ ...meta, text }, c.locale);
	// Never the bytes: where the file lives, for a person to open.
	return respond(
		{
			...meta,
			url: `${c.ctx.publicUrl}${attachment.url}`,
			note: pick(
				c.locale,
				"El contenido no se muestra: es binario o pasa de 10.000 bytes. Ábrelo en la URL.",
				"The content is not shown: it is binary or over 10,000 bytes. Open it at the URL.",
			),
		},
		c.locale,
	);
}

/** The most open milestones `get_context` lists. */
const MILESTONES_IN_CONTEXT = 20;

/** `{ number, name? }`: how an agent names a cycle. */
const cycleRef = (cy: { number: number; name: string | null }) => ({
	number: cy.number,
	...(cy.name ? { name: cy.name } : {}),
});

const cycleLine = (cy: CycleDTO) => ({
	...cycleRef(cy),
	start: cy.startDate,
	end: cy.endDate,
	state: cy.state,
});

const milestoneLine = (m: MilestoneDTO) => ({
	name: m.name,
	...(m.description !== "" ? { description: m.description } : {}),
	...(m.targetDate ? { target: m.targetDate } : {}),
	...(m.closedAt !== null ? { closed: true } : {}),
	percent: m.progress.percent,
});

/** The id of the cycle `ref` means in `project`; `none` and `backlog` are no cycle and fail here. */
async function cycleIdOf(c: Call, project: string, ref: string) {
	const r = await resolve(c, { project, cycle: ref });
	if (!r.cycleId)
		throw new PulsoError(
			"validation",
			pick(
				c.locale,
				`«${ref}» no es un ciclo concreto`,
				`"${ref}" is not a specific cycle`,
			),
			{
				field: "cycle",
				valid: ["current", "next", "previous", "<number>", "<name>"],
			},
		);
	return { id: r.cycleId, project: r.project };
}

async function getCycleTool(input: GetCycleInput, c: Call) {
	const { id } = await cycleIdOf(c, input.project, input.cycle ?? "current");
	const cycle = await getCycleById(c.ctx, c.actor, id, { today: today(c) });
	const page = await searchTasks(c.ctx, c.actor, {
		workspaceId: c.ws,
		projectId: cycle.projectId,
		filter: { conditions: [{ field: "cycle", op: "is", values: [id] }] },
		sort: { field: "rank", dir: "asc" },
		today: today(c),
		...(input.cursor ? { cursor: input.cursor } : {}),
		limit: 20,
	});
	const items = await withClaims(c.ctx.db, page.items, c.ctx.now());
	const names = await namesFor(c, items);
	const p = cycle.progress;
	const pointsTotal = Object.values(p.points).reduce((a, b) => a + b, 0);
	return respond(
		{
			cycle: cycleLine(cycle),
			progress: {
				percent: p.percent,
				tasks: p.tasks,
				...(pointsTotal > 0 ? { points: p.points } : {}),
			},
			total: page.total,
			tasks: items.map((t) => compactTask(t, names, input.detail === "full")),
			...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
		},
		c.locale,
		{ list: "tasks" },
	);
}

async function createCycleTool(input: NewCycleInput, c: Call) {
	const r = await resolve(c, { project: input.project });
	const cycle = await createCycle(
		c.ctx,
		c.actor,
		r.project?.id ?? "",
		{
			...(input.name !== undefined ? { name: input.name } : {}),
			...(input.start !== undefined ? { startDate: input.start } : {}),
			...(input.end !== undefined ? { endDate: input.end } : {}),
		},
		{ today: today(c) },
	);
	return respond({ cycle: cycleLine(cycle) }, c.locale);
}

async function updateCycleTool(input: EditCycleInput, c: Call) {
	const patch = {
		...(input.name !== undefined ? { name: input.name } : {}),
		...(input.start !== undefined ? { startDate: input.start } : {}),
		...(input.end !== undefined ? { endDate: input.end } : {}),
	};
	if (Object.keys(patch).length === 0 && !input.close)
		throw new PulsoError(
			"validation",
			pick(
				c.locale,
				"Indica qué cambiar: name, start, end o close",
				"Say what to change: name, start, end or close",
			),
			{ field: "name", valid: ["name", "start", "end", "close"] },
		);
	const { id } = await cycleIdOf(c, input.project, input.cycle);
	let cycle: CycleDTO | undefined;
	if (Object.keys(patch).length > 0)
		cycle = await updateCycle(c.ctx, c.actor, id, patch, { today: today(c) });
	if (input.close)
		cycle = await closeCycle(c.ctx, c.actor, id, { today: today(c) });
	if (!cycle) throw new Error("unreachable");
	return respond(
		{
			cycle: cycleLine(cycle),
			...(cycle.summary ? { summary: cycle.summary } : {}),
		},
		c.locale,
	);
}

async function createMilestoneTool(input: NewMilestoneInput, c: Call) {
	const m = await createMilestone(c.ctx, c.actor, c.ws, {
		name: input.name,
		...(input.description !== undefined
			? { description: input.description }
			: {}),
		...(input.target !== undefined ? { targetDate: input.target } : {}),
	});
	return respond({ milestone: milestoneLine(m) }, c.locale);
}

async function updateMilestoneTool(input: EditMilestoneInput, c: Call) {
	const r = await resolve(c, { milestone: input.milestone });
	if (!r.milestoneId)
		throw new PulsoError(
			"validation",
			pick(
				c.locale,
				"«none» no es un hito: indica su nombre",
				'"none" is not a milestone: give its name',
			),
			{ field: "milestone", valid: [] },
		);
	const m = await updateMilestone(c.ctx, c.actor, r.milestoneId, {
		...(input.name !== undefined ? { name: input.name } : {}),
		...(input.description !== undefined
			? { description: input.description }
			: {}),
		...(input.target !== undefined ? { targetDate: input.target } : {}),
		...(input.closed !== undefined ? { closed: input.closed } : {}),
	});
	return respond({ milestone: milestoneLine(m) }, c.locale);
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
			'Find tasks by text, status, assignee, labels, priority, type, epic, select/person fields or due date (dueAfter/dueBefore, both days included: a range such as a month), e.g. {"query":"login","assignee":"me","type":"bug"}. Compact items; use cursor for more.',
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
			'Create 1 to 20 tasks in one call, e.g. {"issues":[{"project":"PUL","title":"Fix login","type":"bug","epic":"PUL-5","fields":{"Severity":"High"},"template":"Bug report"}]}. All or nothing.',
		write: true,
		run: createIssue,
	},
	update_issue: {
		description:
			'Change one task, e.g. {"issue":"PUL-12","status":"In review","type":"bug","epic":"none","fields":{"Severity":"High"},"dueDate":"2026-03-31"}.',
		write: true,
		run: updateIssue,
	},
	bulk_update: {
		description:
			'Apply the same changes to up to 100 tasks, e.g. {"issues":["PUL-1","PUL-2"],"changes":{"status":"Done"}}. All or nothing; a status name is looked up in the first task\'s project, field names in each task\'s.',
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
			'Statuses, labels, custom fields, templates, cycles (cyclesEnabled says if the project uses them) and the project\'s agent instructions, e.g. {"project":"PUL"}; without project, an overview of your workspace and your session id.',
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
	move_issue: {
		description:
			'Move a task to another status or reorder it, e.g. {"issue":"PUL-12","status":"Done","position":"top"} or {"issue":"PUL-12","before":"PUL-13"}. Give at most one of before, after, position; before and after also set the status of that column.',
		write: true,
		run: moveIssue,
	},
	restore_issue: {
		description:
			'Bring back a deleted task, e.g. {"issue":"PUL-12"}. It returns to its project with its history; a task that is not deleted is left as it is.',
		write: true,
		run: restoreIssue,
	},
	update_comment: {
		description:
			'Edit your own comment, e.g. {"comment":"<id>","body":"Fixed in 2.2"}. Comment ids are in get_issue detail "full". Comments by other people cannot be edited.',
		write: true,
		run: updateCommentTool,
	},
	delete_comment: {
		description:
			'Delete one of your own comments, e.g. {"comment":"<id>"}. Comment ids are in get_issue detail "full". It cannot be undone.',
		write: true,
		destructive: true,
		run: deleteCommentTool,
	},
	react: {
		description:
			'React to a comment with an emoji name, e.g. {"comment":"<id>","emoji":"rocket"}; "on":false removes your reaction. Emojis: +1, -1, laugh, hooray, confused, heart, rocket, eyes.',
		write: true,
		run: reactTool,
	},
	create_label: {
		description:
			'Create a workspace label, e.g. {"name":"backend","color":"blue"}. Color is optional (default gray); names are unique ignoring case.',
		write: true,
		run: createLabelTool,
	},
	update_label: {
		description:
			'Rename or recolor a label, e.g. {"label":"backend","name":"api","color":"teal"}. Give name, color or both; the label is found by name.',
		write: true,
		run: updateLabelTool,
	},
	list_inbox: {
		description:
			'Your notices (assignments, mentions, comments, status changes, tasks created in projects you follow), newest first, e.g. {} for the unread ones or {"unread_only":false} for all. Each has an id for mark_read; use cursor for more.',
		write: false,
		run: listInbox,
	},
	mark_read: {
		description:
			'Mark notices as read, e.g. {"ids":["<id>"]} (up to 50, from list_inbox) or {"all":true}. Give exactly one; ids that are not yours are ignored. Answers with the unread count.',
		write: true,
		run: markRead,
	},
	get_activity: {
		description:
			'The whole history of a task, comments and changes, newest first, e.g. {"issue":"PUL-12"}; use cursor for older entries. Attachment events carry the attachmentId.',
		write: false,
		run: getActivity,
	},
	attach_file: {
		description:
			'Attach a small file (up to 1 MiB) to a task, e.g. {"issue":"PUL-9","name":"build.log","text":"..."} or {"issue":"PUL-9","name":"shot.png","base64":"..."}. Give exactly one of text or base64.',
		write: true,
		run: attachFile,
	},
	get_attachment: {
		description:
			'Read an attachment by id, e.g. {"attachment":"<id>"}. Text files up to 10,000 bytes come back as text; anything else gives name, type, size and a URL, never the bytes.',
		write: false,
		run: getAttachment,
	},
	get_cycle: {
		description:
			'A cycle with its progress and tasks, e.g. {"project":"PUL"} for the current one or {"project":"PUL","cycle":"next"}; cycle can also be "previous", a number or a name. Use cursor for more tasks.',
		write: false,
		run: getCycleTool,
	},
	create_cycle: {
		description:
			'Create a cycle (sprint), e.g. {"project":"PUL","name":"Sprint 4"}; without start and end it begins after the last cycle and lasts the project\'s usual weeks. Dates cannot overlap another cycle.',
		write: true,
		run: createCycleTool,
	},
	update_cycle: {
		description:
			'Rename, move the dates of or close a cycle, e.g. {"project":"PUL","cycle":"current","close":true}. Closing moves its open tasks to the next cycle and answers with a summary.',
		write: true,
		run: updateCycleTool,
	},
	create_milestone: {
		description:
			'Create a milestone shared by the workspace, e.g. {"name":"Lanzamiento","target":"2026-03-30"}. Names are unique ignoring case; put tasks in it with update_issue milestone.',
		write: true,
		run: createMilestoneTool,
	},
	update_milestone: {
		description:
			'Rename, reschedule or close a milestone found by name, e.g. {"milestone":"Lanzamiento","target":"2026-04-15"} or {"milestone":"Lanzamiento","closed":true}.',
		write: true,
		run: updateMilestoneTool,
	},
};

/** Community's tools that change things. */
const WRITE_TOOLS: ReadonlySet<string> = new Set(
	(Object.keys(SPECS) as McpToolName[]).filter((n) => SPECS[n].write),
);

/**
 * Whether `name` changes things, Community's or the active extension's: hidden
 * from a read token, which gets a permission error if it calls one.
 */
export const isWriteTool = (name: string, extensions?: ToolHost): boolean =>
	WRITE_TOOLS.has(name) ||
	(extensions?.tools().some((t) => t.name === name && t.write) ?? false);

export interface ToolHandles {
	delete: RegisteredTool;
	/** Puts the active extension's tools in place of the last ones. */
	syncExtensionTools(): void;
}

interface Extra {
	authInfo?: { extra?: Record<string, unknown> };
	/** Aborted once the request is cancelled or its session closed. */
	signal?: AbortSignal;
}

/**
 * The stored language of the person `actor` names, even one who can no longer
 * act (disabled, token revoked or expired); English when there is none.
 * Never throws: `actor` comes back from a module's store.
 */
async function storedLocale(ctx: Ctx, actor: Actor): Promise<McpLocale> {
	try {
		if (actor.kind !== "user" || typeof actor.userId !== "string")
			return DEFAULT_LOCALE;
		const [row] = await ctx.db
			.select({ locale: schema.users.locale })
			.from(schema.users)
			.where(eq(schema.users.id, actor.userId))
			.limit(1);
		return row?.locale === "es" || row?.locale === "en"
			? row.locale
			: DEFAULT_LOCALE;
	} catch {
		return DEFAULT_LOCALE;
	}
}

/** The language of the token's owner: theirs when it is one Pulso speaks, else English. */
export async function localeOf(ctx: Ctx, actor: Actor): Promise<McpLocale> {
	const { locale } = await requireUser(ctx.db, actor);
	return locale === "es" || locale === "en" ? locale : DEFAULT_LOCALE;
}

/** What a tool that failed answers: never a message that was not meant for the client. */
function failed(
	ctx: Ctx,
	name: string,
	err: unknown,
	locale: McpLocale,
): ToolReply {
	try {
		// A module's failure is already in the log, under its own id.
		if (!(err instanceof PulsoError || err instanceof ModuleFailed))
			ctx.log.warn(`MCP tool ${name} failed unexpectedly`);
		return failure(errorText(err, locale, appNameOf(ctx)));
	} catch {
		// A module's policy threw what cannot be read, and the SDK sends a client
		// the message of whatever escapes a tool.
		ctx.log.warn(`MCP tool ${name} failed with an error that cannot be read`);
		return failure(errorText(null, locale, appNameOf(ctx)));
	}
}

/**
 * `host.mcp.run`: runs a tool later, as whoever asked for it (what `beforeTool`
 * held), inside the module's call `ext`. There is no `beforeTool` and no call
 * limit; the rest is a direct call's, decided now: the actor is rebuilt from
 * its token as the database has it, the arguments are validated again, and
 * scope, workspace setting and permissions are checked again. It never
 * rejects: a refusal is an error reply, worded like the direct one.
 */
export async function runHeldTool(
	env: { ctx: Ctx; timeZone: string; ext: ExtensionCall },
	name: string,
	input: unknown,
	asker: Actor,
): Promise<ToolReply> {
	const { ctx, ext } = env;
	// Said in the asker's language even when their token no longer works.
	let locale = await storedLocale(ctx, asker);
	try {
		const actor = await currentTokenActor(ctx, asker);
		if (actor?.kind !== "user" || !actor.token) throw unauthenticated();
		locale = await localeOf(ctx, actor);
		const { scope, workspaceId: ws } = actor.token;
		const call: Call = { ctx, actor, ws, locale, timeZone: env.timeZone };
		// It comes back from the module's store: `["delete_issue"]` reads as a key too.
		if (typeof name !== "string") throw unknownTool();
		if (!Object.hasOwn(SPECS, name))
			return await runModuleTool(ext, { name, input, call }, { hook: false });
		const own = name as McpToolName;
		const spec = SPECS[own] as Spec<McpToolName>;
		if (spec.write && scope !== "write") throw readOnlyToken();
		if (
			own === "delete_issue" &&
			(await getWorkspace(ctx, actor, ws)).mcpAllowDelete !== true
		)
			throw deleteNotAllowed();
		const checked = MCP_TOOL_INPUTS[own].safeParse(input);
		if (!checked.success) throw invalidArguments(checked.error.issues);
		return await spec.run(checked.data as Inputs[McpToolName], call);
	} catch (err) {
		return failed(ctx, name, err, locale);
	}
}

/**
 * Registers every tool on a session's server, the active extension's included.
 * Write tools stay hidden for a read token.
 */
export function registerTools(
	server: McpServer,
	env: {
		ctx: Ctx;
		limiter: RateLimiter;
		sessionKey: string;
		/** `PULSO_TIMEZONE`: the zone whose day is "today". */
		timeZone: string;
		/** Told the name of every tool a client calls (for "Probar conexión"). */
		onCall?: (tool: string) => void;
		/** Where the extension's tools and its `beforeTool` come from. */
		extensions?: ToolHost | undefined;
		/** Counts each call until it ends: it can outlive its answer. */
		intake: Intake;
	},
	scope: "read" | "write",
): ToolHandles {
	/**
	 * The callback of the tool `name`: who calls, the call limit and "Probar
	 * conexión", then `run`, with whatever it throws worded for the client.
	 */
	const handler =
		(name: string, run: (input: unknown, call: Call) => Promise<ToolReply>) =>
		(input: unknown, extra: Extra) =>
			env.intake.during(() => handled(name, run, input, extra));
	async function handled(
		name: string,
		run: (input: unknown, call: Call) => Promise<ToolReply>,
		input: unknown,
		extra: Extra,
	): Promise<ToolReply> {
		const actor = extra.authInfo?.extra?.actor as Actor | undefined;
		if (actor?.kind !== "user" || !actor.token)
			return failure(
				errorText(unauthenticated(), DEFAULT_LOCALE, appNameOf(env.ctx)),
			);
		let locale: McpLocale = DEFAULT_LOCALE;
		try {
			locale = await localeOf(env.ctx, actor);
			// Not wanted any more: never start it (the extension may be gone by now).
			if (extra.signal?.aborted) return failure(CANCELLED);
			env.limiter.hit(env.sessionKey);
			env.onCall?.(name);
			return await run(input, {
				ctx: env.ctx,
				actor,
				ws: actor.token.workspaceId,
				locale,
				timeZone: env.timeZone,
			});
		} catch (err) {
			return failed(env.ctx, name, err, locale);
		}
	}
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
			handler(name, async (input, call) => {
				const ext = env.extensions?.enter();
				if (ext) {
					// Only the hook is the module's: the tool itself holds no deactivation.
					try {
						const q = { name, input, write: spec.write, call };
						const held = await heldBack(ext, q);
						if (held) return held;
						// Only a hook is waited for here: without one, nothing to look at again.
						if (ext.beforeTool) await assertTokenWorks(call);
					} finally {
						ext.leave();
					}
				}
				return spec.run(input as Inputs[McpToolName], call);
			}) as never,
		);
		if (spec.write && scope === "read") tool.disable();
		handles[name] = tool;
	}
	const del = handles.delete_issue;
	if (!del) throw new Error("delete_issue is not registered");
	del.disable();
	const moduleTools = sessionModuleTools({
		server,
		extensions: env.extensions,
		scope,
		handler: (name) =>
			handler(name, async (input, call) => {
				const ext = env.extensions?.enter() ?? null;
				try {
					return await runModuleTool(
						ext,
						{ name, input, call },
						{ hook: true },
					);
				} finally {
					ext?.leave();
				}
			}),
	});
	moduleTools.sync();
	return { delete: del, syncExtensionTools: moduleTools.sync };
}
