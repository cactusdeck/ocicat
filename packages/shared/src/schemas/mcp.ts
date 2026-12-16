import { z } from "zod";
import { TASK_TYPES } from "../filterFields";
import { ColorName } from "../palette";
import { PRIORITIES } from "../priorities";
import { MCP_LIST_MAX } from "../tokenFormat";
import { REACTIONS } from "./comment";
import { RELATION_TYPES } from "./task";

/*
 * Inputs of the MCP tools. They become JSON Schema for `tools/list`, so they
 * stay plain: objects, strings, enums and bounded arrays, a `.describe()` on
 * every field, no transforms. Cross-field rules ("nothing to update", a status
 * that does not exist) are enforced in core, which answers with `details.valid`.
 */

export const MCP_CREATE_MAX = 20;
/** The most `attach_file` takes, once decoded (1 MiB). */
export const MCP_ATTACH_MAX_BYTES = 1024 * 1024;
/** Base64 of {@link MCP_ATTACH_MAX_BYTES} bytes is 1,398,104 characters (4 per 3 bytes, padded). */
const MCP_BASE64_MAX_CHARS = Math.ceil(MCP_ATTACH_MAX_BYTES / 3) * 4;
export const MCP_MARK_READ_MAX = 50;
export const MCP_BULK_MAX = 100;
const MCP_REFS_MAX = 20;
const MCP_BODY_MAX = 10_000;
/** The most custom fields a create or update names, and a search filters by. */
const MCP_FIELDS_MAX = 20;
const MCP_FIELD_FILTERS_MAX = 10;

/** A `z.record` refused, with a clear message, past `max` keys. */
const atMostKeys = (max: number) =>
	[
		(record: Record<string, unknown>) => Object.keys(record).length <= max,
		{ message: `At most ${max} fields.` },
	] as const;

export const TaskRefInput = z
	.string()
	.trim()
	.min(1)
	.max(64)
	.describe('A task reference such as "OCI-12" (or a task id).');
export const PersonRef = z
	.string()
	.trim()
	.min(1)
	.max(200)
	.describe(
		'A person: "me" or "yo" for yourself, or a name ("Ada Lovelace") or email ("ada@acme.com").',
	);
export const ProjectRef = z
	.string()
	.trim()
	.min(1)
	.max(80)
	.describe('A project key ("OCI"), name ("Website") or id.');
export const StatusRef = z
	.string()
	.trim()
	.min(1)
	.max(60)
	.describe('A status name, for example "In review".');
export const LabelRef = z
	.string()
	.trim()
	.min(1)
	.max(60)
	.describe('A label name, for example "bug".');
export const TypeInput = z
	.enum(TASK_TYPES)
	.describe('Task type: "task", "story", "bug" or "epic".');
export const EpicRef = z
	.string()
	.trim()
	.min(1)
	.max(64)
	.describe(
		'An epic reference such as "OCI-5" (a task of type epic in the same project); "none" removes the epic.',
	);
export const FieldsInput = z
	.record(
		z.string().min(1).max(60),
		z.union([z.string().max(500), z.number(), z.null()]),
	)
	.refine(...atMostKeys(MCP_FIELDS_MAX))
	.describe(
		`Custom field values by field name, e.g. {"Severity":"High","Points":3}. Text, number, "2026-03-31", an option name or a person ("me", name, e-mail); null clears. At most ${MCP_FIELDS_MAX}.`,
	);
const FieldsFilter = z
	.record(
		z.string().min(1).max(60),
		z.union([z.string().max(200), z.array(z.string().max(200)).max(20)]),
	)
	.refine(...atMostKeys(MCP_FIELD_FILTERS_MAX))
	.describe(
		`Only tasks whose select or person fields match, e.g. {"Severity":["High","Critical"]}. Needs project. At most ${MCP_FIELD_FILTERS_MAX} fields, 20 values each.`,
	);
export const CycleRef = z
	.string()
	.trim()
	.min(1)
	.max(60)
	.describe(
		'A cycle of the project: "current", "next", "previous", its number ("3") or its name ("Sprint 4").',
	);
const CycleChoice = z
	.string()
	.trim()
	.min(1)
	.max(60)
	.describe(
		'The task\'s cycle: "current", "next", its number ("3") or its name; "none" or "backlog" takes it out of any cycle. Needs the project, which the task gives.',
	);
export const MilestoneRef = z
	.string()
	.trim()
	.min(1)
	.max(80)
	.describe('A milestone name, for example "Launch".');
const MilestoneChoice = z
	.string()
	.trim()
	.min(1)
	.max(80)
	.describe(
		'The task\'s milestone by name, for example "Launch"; "none" removes it.',
	);
export type TaskRefInput = z.infer<typeof TaskRefInput>;
export type PersonRef = z.infer<typeof PersonRef>;
export type ProjectRef = z.infer<typeof ProjectRef>;
export type StatusRef = z.infer<typeof StatusRef>;
export type LabelRef = z.infer<typeof LabelRef>;

const Priority = z
	.enum(PRIORITIES)
	.describe('Priority: "urgent", "high", "medium", "low" or "none".');
const Day = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.describe('A calendar day as "2026-03-31".');
const Detail = z
	.enum(["summary", "full"])
	.optional()
	.describe(
		'"summary" (default) returns the essential fields; "full" adds the rest.',
	);
const Cursor = z
	.string()
	.max(500)
	.optional()
	.describe("The nextCursor of the previous page, to get the next one.");
const Limit = z
	.number()
	.int()
	.min(1)
	.max(MCP_LIST_MAX)
	.default(20)
	.describe(`How many items to return, 1 to ${MCP_LIST_MAX} (default 20).`);

/** How `search_issues` can order its results; `updated` when none is given. */
export const SEARCH_ISSUES_SORTS = [
	"rank",
	"updated",
	"due",
	"priority",
	"created",
] as const;
export type SearchIssuesSort = (typeof SEARCH_ISSUES_SORTS)[number];

export const SearchIssuesInput = z.strictObject({
	query: z
		.string()
		.trim()
		.max(200)
		.optional()
		.describe(
			'Words to look for in titles and descriptions, for example "login bug".',
		),
	project: ProjectRef.optional(),
	status: StatusRef.optional().describe(
		'A status name (needs project), for example "In review", or a category: "unstarted", "started", "done" or "canceled".',
	),
	assignee: PersonRef.optional(),
	labels: z
		.array(LabelRef)
		.max(MCP_REFS_MAX)
		.optional()
		.describe(
			'Only tasks with at least one of these labels, for example ["bug"].',
		),
	priority: Priority.optional(),
	type: TypeInput.optional(),
	cycle: z
		.string()
		.trim()
		.min(1)
		.max(60)
		.optional()
		.describe(
			'Only tasks of this cycle, e.g. "current", "next", "3" or a name (all but "current" need project); "none" for tasks without a cycle; "backlog" for no cycle or one that already ended.',
		),
	milestone: MilestoneChoice.optional().describe(
		'Only tasks of this milestone, e.g. "Launch"; "none" for tasks without one.',
	),
	epic: EpicRef.optional().describe(
		'Only tasks of this epic, e.g. "OCI-5" (sub-tasks without their own epic count under their parent\'s); "none" for tasks without an epic.',
	),
	fields: FieldsFilter.optional(),
	dueBefore: Day.optional().describe(
		'Only tasks due on or before this day, for example "2026-03-31".',
	),
	dueAfter: Day.optional().describe(
		'Only tasks due on or after this day, for example "2026-03-01".',
	),
	sort: z
		.enum(SEARCH_ISSUES_SORTS)
		.optional()
		.describe(
			'Order of the results: "updated" (most recent first, the default), "rank" (the order the team keeps by hand, as in the backlog; use it with project), "due" (earliest first, none last), "priority" (urgent first) or "created" (newest first).',
		),
	limit: Limit,
	cursor: Cursor,
	detail: Detail,
});
/** Input type: `limit` is optional for callers. */
export type SearchIssuesInput = z.input<typeof SearchIssuesInput>;

export const GetIssueInput = z.strictObject({
	issue: TaskRefInput,
	detail: Detail,
});
export type GetIssueInput = z.infer<typeof GetIssueInput>;

const NewIssue = z.strictObject({
	project: ProjectRef,
	title: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.describe('Task title, for example "Fix login redirect".'),
	description: z
		.string()
		.max(MCP_BODY_MAX)
		.optional()
		.describe("Markdown description."),
	status: StatusRef.optional(),
	priority: Priority.optional(),
	assignees: z
		.array(PersonRef)
		.max(MCP_REFS_MAX)
		.optional()
		.describe('People to assign, for example ["me"].'),
	labels: z
		.array(LabelRef)
		.max(MCP_REFS_MAX)
		.optional()
		.describe('Labels to add, for example ["bug"].'),
	estimate: z
		.number()
		.int()
		.min(0)
		.max(100)
		.optional()
		.describe("Estimate in points, 0 to 100."),
	startDate: Day.optional(),
	dueDate: Day.optional(),
	parent: TaskRefInput.optional().describe('Parent task, for example "OCI-3".'),
	type: TypeInput.optional(),
	epic: EpicRef.optional(),
	cycle: CycleChoice.optional(),
	milestone: MilestoneChoice.optional(),
	fields: FieldsInput.optional(),
	template: z
		.string()
		.trim()
		.min(1)
		.max(50)
		.optional()
		.describe(
			'A template name of the project, e.g. "Bug report"; it gives default values and subtasks, and what you pass wins.',
		),
});

export const CreateIssueInput = z.strictObject({
	issues: z
		.array(NewIssue)
		.min(1)
		.max(MCP_CREATE_MAX)
		.describe(`The tasks to create, 1 to ${MCP_CREATE_MAX}.`),
});
export type CreateIssueInput = z.infer<typeof CreateIssueInput>;

const BulkChanges = z.strictObject({
	status: StatusRef.optional(),
	priority: Priority.optional(),
	addAssignees: z
		.array(PersonRef)
		.max(MCP_REFS_MAX)
		.optional()
		.describe('People to add as assignees, for example ["me"].'),
	removeAssignees: z
		.array(PersonRef)
		.max(MCP_REFS_MAX)
		.optional()
		.describe('People to remove from assignees, for example ["ada@acme.com"].'),
	addLabels: z
		.array(LabelRef)
		.max(MCP_REFS_MAX)
		.optional()
		.describe('Labels to add, for example ["bug"].'),
	removeLabels: z
		.array(LabelRef)
		.max(MCP_REFS_MAX)
		.optional()
		.describe('Labels to remove, for example ["wontfix"].'),
	estimate: z
		.number()
		.int()
		.min(0)
		.max(100)
		.nullable()
		.optional()
		.describe("Estimate in points; null clears it."),
	startDate: Day.nullable()
		.optional()
		.describe('Start day, for example "2026-03-01"; null clears it.'),
	dueDate: Day.nullable()
		.optional()
		.describe('Due day, for example "2026-03-31"; null clears it.'),
	parent: TaskRefInput.nullable()
		.optional()
		.describe('Parent task, for example "OCI-3"; null removes the parent.'),
	type: TypeInput.optional(),
	epic: EpicRef.optional(),
	cycle: CycleChoice.optional(),
	milestone: MilestoneChoice.optional(),
	fields: FieldsInput.optional(),
});

export const UpdateIssueInput = z.strictObject({
	...BulkChanges.shape,
	issue: TaskRefInput,
	title: z.string().trim().min(1).max(200).optional().describe("New title."),
	description: z
		.string()
		.max(MCP_BODY_MAX)
		.optional()
		.describe("New Markdown description (replaces the old one)."),
});
export type UpdateIssueInput = z.infer<typeof UpdateIssueInput>;

export const BulkUpdateInput = z.strictObject({
	issues: z
		.array(TaskRefInput)
		.min(1)
		.max(MCP_BULK_MAX)
		.describe(
			`Tasks to change, 1 to ${MCP_BULK_MAX}, for example ["OCI-1","OCI-2"].`,
		),
	changes: BulkChanges.describe("The same changes applied to every task."),
});
export type BulkUpdateInput = z.infer<typeof BulkUpdateInput>;

export const AddCommentInput = z.strictObject({
	issue: TaskRefInput,
	body: z
		.string()
		.trim()
		.min(1)
		.max(MCP_BODY_MAX)
		.describe("Markdown comment text."),
});
export type AddCommentInput = z.infer<typeof AddCommentInput>;

export const LinkIssuesInput = z.strictObject({
	issue: TaskRefInput,
	target: TaskRefInput.describe('The other task, for example "OCI-13".'),
	type: z
		.enum(RELATION_TYPES)
		.describe('"blocks" (issue blocks target), "relates" or "duplicates".'),
	remove: z
		.boolean()
		.optional()
		.describe("true removes the link instead of adding it."),
});
export type LinkIssuesInput = z.infer<typeof LinkIssuesInput>;

export const ListProjectsInput = z.strictObject({
	detail: Detail.describe(
		'"summary" (default) lists key and name; "full" adds each project\'s statuses and the workspace labels.',
	),
	includeArchived: z
		.boolean()
		.optional()
		.describe("true also lists archived projects."),
	limit: Limit,
	cursor: Cursor,
});
/** Input type: `limit` is optional for callers. */
export type ListProjectsInput = z.input<typeof ListProjectsInput>;

export const MyQueueInput = z.strictObject({
	project: ProjectRef.optional(),
	limit: Limit,
	cursor: Cursor,
	detail: Detail,
});
/** Input type: `limit` is optional for callers. */
export type MyQueueInput = z.input<typeof MyQueueInput>;

export const ClaimIssueInput = z.strictObject({ issue: TaskRefInput });
export type ClaimIssueInput = z.infer<typeof ClaimIssueInput>;

export const ReleaseIssueInput = z.strictObject({ issue: TaskRefInput });
export type ReleaseIssueInput = z.infer<typeof ReleaseIssueInput>;

export const DeleteIssueInput = z.strictObject({ issue: TaskRefInput });
export type DeleteIssueInput = z.infer<typeof DeleteIssueInput>;

export const GetContextInput = z.strictObject({
	project: ProjectRef.optional().describe(
		'Project whose statuses, labels and instructions you want, for example "OCI". Omit to get the workspace overview.',
	),
});
export type GetContextInput = z.infer<typeof GetContextInput>;

/** Give `eventId` or `sessionId`; core rejects none or both (a JSON Schema `oneOf` would hide `type: "object"` from MCP). */
export const UndoInput = z.strictObject({
	eventId: z
		.string()
		.min(1)
		.max(64)
		.optional()
		.describe("Id of one history event to undo."),
	sessionId: z
		.string()
		.min(1)
		.max(64)
		.optional()
		.describe("Id of an agent session whose changes are all undone."),
});
export type UndoInput = z.infer<typeof UndoInput>;

export const MoveIssueInput = z.strictObject({
	issue: TaskRefInput,
	status: StatusRef.optional().describe(
		"Move to this status (column). Without a position the task keeps its place in the order.",
	),
	before: TaskRefInput.optional().describe(
		'Put the task right before this one, e.g. "OCI-13"; its column decides the status.',
	),
	after: TaskRefInput.optional().describe(
		'Put the task right after this one, e.g. "OCI-13", in its column.',
	),
	position: z
		.enum(["top", "bottom"])
		.optional()
		.describe('"top" or "bottom" of the column (of status, if given).'),
});
export type MoveIssueInput = z.infer<typeof MoveIssueInput>;

export const RestoreIssueInput = z.strictObject({
	issue: TaskRefInput.describe('The deleted task, for example "OCI-12".'),
});
export type RestoreIssueInput = z.infer<typeof RestoreIssueInput>;

const CommentId = z
	.string()
	.trim()
	.min(1)
	.max(64)
	.describe('A comment id, as shown by get_issue detail "full".');

export const EditCommentInput = z.strictObject({
	comment: CommentId,
	body: z
		.string()
		.trim()
		.min(1)
		.max(MCP_BODY_MAX)
		.describe("New Markdown text (replaces the old one)."),
});
export type EditCommentInput = z.infer<typeof EditCommentInput>;

export const DeleteCommentInput = z.strictObject({ comment: CommentId });
export type DeleteCommentInput = z.infer<typeof DeleteCommentInput>;

export const ReactInput = z.strictObject({
	comment: CommentId,
	emoji: z
		.enum(REACTIONS)
		.describe(`One of ${REACTIONS.map((r) => `"${r}"`).join(", ")}.`),
	on: z
		.boolean()
		.optional()
		.describe("true (default) adds your reaction, false removes it."),
});
export type ReactInput = z.infer<typeof ReactInput>;

export const NewLabelInput = z.strictObject({
	name: z
		.string()
		.trim()
		.min(1)
		.max(40)
		.describe('Label name, e.g. "backend".'),
	color: ColorName.optional().describe(
		`Color name, one of ${ColorName.options.join(", ")} (default gray).`,
	),
});
export type NewLabelInput = z.infer<typeof NewLabelInput>;

export const EditLabelInput = z.strictObject({
	label: LabelRef,
	name: z
		.string()
		.trim()
		.min(1)
		.max(40)
		.optional()
		.describe("New name for the label."),
	color: ColorName.optional().describe(
		`New color, one of ${ColorName.options.join(", ")}.`,
	),
});
export type EditLabelInput = z.infer<typeof EditLabelInput>;

export const ListInboxInput = z.strictObject({
	unread_only: z
		.boolean()
		.optional()
		.describe(
			"true (default) lists only unread notices; false includes read ones.",
		),
	cursor: Cursor,
});
export type ListInboxInput = z.infer<typeof ListInboxInput>;

/** Give `ids` or `all`; the tool rejects none or both (a JSON Schema `oneOf` would hide `type: "object"` from MCP). */
export const MarkReadInput = z.strictObject({
	ids: z
		.array(z.string().trim().min(1).max(64))
		.min(1)
		.max(MCP_MARK_READ_MAX)
		.optional()
		.describe(
			`Notice ids from list_inbox, 1 to ${MCP_MARK_READ_MAX}; ids that are not yours are ignored.`,
		),
	all: z.literal(true).optional().describe("true marks every notice as read."),
});
export type MarkReadInput = z.infer<typeof MarkReadInput>;

export const GetActivityInput = z.strictObject({
	issue: TaskRefInput,
	cursor: Cursor,
});
export type GetActivityInput = z.infer<typeof GetActivityInput>;

/** Give `text` or `base64`; the tool rejects none or both. */
export const AttachFileInput = z.strictObject({
	issue: TaskRefInput,
	name: z
		.string()
		.trim()
		.min(1)
		.max(255)
		.describe('File name with extension, e.g. "build.log".'),
	text: z
		.string()
		.max(MCP_ATTACH_MAX_BYTES)
		.optional()
		.describe("The file as plain text (UTF-8), at most 1 MiB."),
	base64: z
		.string()
		.max(MCP_BASE64_MAX_CHARS)
		.optional()
		.describe("The file as standard base64, at most 1 MiB once decoded."),
});
export type AttachFileInput = z.infer<typeof AttachFileInput>;

export const GetAttachmentInput = z.strictObject({
	attachment: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.describe("An attachment id, as listed by get_issue."),
});
export type GetAttachmentInput = z.infer<typeof GetAttachmentInput>;

export const GetCycleInput = z.strictObject({
	project: ProjectRef,
	cycle: CycleRef.optional().describe(
		'Which cycle: "current" (default), "next", "previous", a number or a name.',
	),
	detail: Detail,
	cursor: Cursor,
});
export type GetCycleInput = z.infer<typeof GetCycleInput>;

export const NewCycleInput = z.strictObject({
	project: ProjectRef,
	name: z
		.string()
		.trim()
		.min(1)
		.max(60)
		.optional()
		.describe('Cycle name, for example "Sprint 4".'),
	start: Day.optional().describe(
		'First day, for example "2026-03-02". Without dates the cycle starts the day after the last one and lasts the project\'s usual weeks.',
	),
	end: Day.optional().describe(
		'Last day, for example "2026-03-15"; give start too.',
	),
});
export type NewCycleInput = z.infer<typeof NewCycleInput>;

export const EditCycleInput = z.strictObject({
	project: ProjectRef,
	cycle: CycleRef,
	name: z
		.string()
		.trim()
		.max(60)
		.optional()
		.describe("New name; an empty text removes it."),
	start: Day.optional(),
	end: Day.optional(),
	close: z
		.literal(true)
		.optional()
		.describe(
			"true closes the cycle now; its open tasks move to the next cycle.",
		),
});
export type EditCycleInput = z.infer<typeof EditCycleInput>;

export const NewMilestoneInput = z.strictObject({
	name: z
		.string()
		.trim()
		.min(1)
		.max(80)
		.describe('Milestone name, for example "Launch"; unique ignoring case.'),
	description: z
		.string()
		.trim()
		.max(2000)
		.optional()
		.describe("What the milestone is."),
	target: Day.optional().describe('Target day, for example "2026-03-30".'),
});
export type NewMilestoneInput = z.infer<typeof NewMilestoneInput>;

export const EditMilestoneInput = z.strictObject({
	milestone: MilestoneRef,
	name: z
		.string()
		.trim()
		.min(1)
		.max(80)
		.optional()
		.describe("New name for the milestone."),
	description: z
		.string()
		.trim()
		.max(2000)
		.optional()
		.describe("New description (replaces the old one)."),
	target: Day.nullable()
		.optional()
		.describe('Target day, for example "2026-03-30"; null clears it.'),
	closed: z
		.boolean()
		.optional()
		.describe("true closes the milestone, false opens it again."),
});
export type EditMilestoneInput = z.infer<typeof EditMilestoneInput>;

/** Tool name to input schema; the server registers each of these. */
export const MCP_TOOL_INPUTS = {
	search_issues: SearchIssuesInput,
	get_issue: GetIssueInput,
	create_issue: CreateIssueInput,
	update_issue: UpdateIssueInput,
	bulk_update: BulkUpdateInput,
	add_comment: AddCommentInput,
	link_issues: LinkIssuesInput,
	list_projects: ListProjectsInput,
	my_queue: MyQueueInput,
	claim_issue: ClaimIssueInput,
	release_issue: ReleaseIssueInput,
	get_context: GetContextInput,
	undo: UndoInput,
	delete_issue: DeleteIssueInput,
	move_issue: MoveIssueInput,
	restore_issue: RestoreIssueInput,
	update_comment: EditCommentInput,
	delete_comment: DeleteCommentInput,
	react: ReactInput,
	create_label: NewLabelInput,
	update_label: EditLabelInput,
	list_inbox: ListInboxInput,
	mark_read: MarkReadInput,
	get_activity: GetActivityInput,
	attach_file: AttachFileInput,
	get_attachment: GetAttachmentInput,
	get_cycle: GetCycleInput,
	create_cycle: NewCycleInput,
	update_cycle: EditCycleInput,
	create_milestone: NewMilestoneInput,
	update_milestone: EditMilestoneInput,
} as const;
export type McpToolName = keyof typeof MCP_TOOL_INPUTS;

/** Arguments of the MCP prompts (`/triage`, `/standup`, `/plan-cycle`), as raw zod shapes the SDK registers. */
export const MCP_PROMPT_ARGS = {
	triage: {
		project: ProjectRef.optional().describe(
			'Project to triage, for example "OCI". Omit for every project you can read.',
		),
	},
	standup: {
		project: ProjectRef.optional().describe(
			'Limit the summary to one project, for example "OCI".',
		),
	},
	"plan-cycle": {
		project: ProjectRef.describe(
			'Project whose next cycle to plan, for example "OCI".',
		),
	},
} as const;
