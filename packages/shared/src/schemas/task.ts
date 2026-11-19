import { z } from "zod";
import { PRIORITIES } from "../priorities";
import { TASK_TYPES } from "../taskTypes";
import { TaskClaimDTO } from "./agent";
import { AttachmentDTO } from "./attachment";
import { trimmed } from "./common";
import { FieldValue, FieldValuesInput } from "./customField";
import { TaskLinkDTO } from "./integration";
import { ProjectBriefDTO } from "./project";
import { StatusCategory, TaskWarning } from "./status";

export const Priority = z.enum(PRIORITIES);
export type Priority = z.infer<typeof Priority>;

/** A calendar day, `YYYY-MM-DD`; not an instant, so it never shifts with time zones. */
export const CalendarDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.refine(
		(s) => {
			const [y, m, d] = s.split("-").map(Number) as [number, number, number];
			// setUTCFullYear keeps years 0-99 as written (Date.UTC maps them to 1900-1999).
			const date = new Date(0);
			date.setUTCFullYear(y, m - 1, d);
			return (
				date.getUTCFullYear() === y &&
				date.getUTCMonth() === m - 1 &&
				date.getUTCDate() === d
			);
		},
		{ message: "Not a real date" },
	);

export const TaskType = z.enum(TASK_TYPES);
export type TaskType = z.infer<typeof TaskType>;

export const TaskTitle = trimmed(1, 200);
export const Markdown = z.string().max(50_000);
export const Estimate = z.number().int().min(0).max(100);
export const MAX_ASSIGNEES = 20;
export const MAX_LABELS = 20;

const IdList = z.array(z.string()).max(MAX_ASSIGNEES);

export const CreateTaskInput = z
	.object({
		projectId: z.string(),
		title: TaskTitle,
		description: Markdown.default(""),
		statusId: z.string().optional(),
		priority: Priority.default("none"),
		assigneeIds: z.array(z.string()).max(MAX_ASSIGNEES).default([]),
		primaryAssigneeId: z.string().nullable().optional(),
		labelIds: z.array(z.string()).max(MAX_LABELS).default([]),
		estimate: Estimate.nullable().optional(),
		startDate: CalendarDate.nullable().optional(),
		dueDate: CalendarDate.nullable().optional(),
		parentId: z.string().nullable().optional(),
		type: TaskType.default("task"),
		epicId: z.string().nullable().optional(),
		/** A cycle of the same project that is not closed. */
		cycleId: z.string().nullable().optional(),
		/** An open milestone of the workspace. */
		milestoneId: z.string().nullable().optional(),
		fields: FieldValuesInput.optional(),
		/** Only adds the template's subtasks; the other values travel explicitly. */
		templateId: z.string().optional(),
	})
	.superRefine((v, ctx) => {
		if (v.primaryAssigneeId && !v.assigneeIds.includes(v.primaryAssigneeId)) {
			ctx.addIssue({
				code: "custom",
				path: ["primaryAssigneeId"],
				message: "The primary assignee must be one of the assignees",
			});
		}
		if (v.startDate && v.dueDate && v.startDate > v.dueDate) {
			ctx.addIssue({
				code: "custom",
				path: ["dueDate"],
				message: "The due date cannot be before the start date",
			});
		}
	});
export type CreateTaskInput = z.infer<typeof CreateTaskInput>;

export const UpdateTaskInput = z
	.object({
		title: TaskTitle.optional(),
		description: Markdown.optional(),
		statusId: z.string().optional(),
		priority: Priority.optional(),
		primaryAssigneeId: z.string().nullable().optional(),
		estimate: Estimate.nullable().optional(),
		startDate: CalendarDate.nullable().optional(),
		dueDate: CalendarDate.nullable().optional(),
		parentId: z.string().nullable().optional(),
		type: TaskType.optional(),
		epicId: z.string().nullable().optional(),
		cycleId: z.string().nullable().optional(),
		milestoneId: z.string().nullable().optional(),
		addAssigneeIds: IdList.optional(),
		removeAssigneeIds: IdList.optional(),
		addLabelIds: z.array(z.string()).max(MAX_LABELS).optional(),
		removeLabelIds: z.array(z.string()).max(MAX_LABELS).optional(),
		fields: FieldValuesInput.optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateTaskInput = z.infer<typeof UpdateTaskInput>;

export const MoveTaskInput = z
	.object({
		statusId: z.string().optional(),
		/**
		 * Workspace board: the first status (by position) of this category in the task's
		 * project. A task already in the category keeps its status. Excludes `statusId`.
		 */
		statusCategory: StatusCategory.optional(),
		/** null = top of the column. Absent (and no other position) = status only: the task keeps its place. */
		afterTaskId: z.string().nullable().optional(),
		/** Right before this task; its column decides the status. */
		beforeTaskId: z.string().optional(),
		/** The bottom of the column, even when the caller has not loaded all of it. */
		atEnd: z.literal(true).optional(),
		/** The top of the column. */
		atStart: z.literal(true).optional(),
		/**
		 * Only the project-wide order changes: the task goes next to the neighbour whatever its
		 * status and keeps its own. Needs a position and no `statusId`.
		 */
		keepStatus: z.literal(true).optional(),
	})
	.superRefine((v, ctx) => {
		// `afterTaskId: null` next to `atEnd` is the old way of saying "end" and stays valid.
		const positions = [
			v.afterTaskId !== undefined && !(v.atEnd && v.afterTaskId === null),
			v.beforeTaskId !== undefined,
			v.atEnd === true,
			v.atStart === true,
		].filter(Boolean).length;
		if (positions > 1)
			ctx.addIssue({
				code: "custom",
				path: ["afterTaskId"],
				message: "Give only one of afterTaskId, beforeTaskId, atEnd or atStart",
			});
		else if (v.statusCategory !== undefined && v.statusId !== undefined)
			ctx.addIssue({
				code: "custom",
				path: ["statusCategory"],
				message: "Give a status or a category, not both",
			});
		else if (v.keepStatus && v.statusCategory !== undefined)
			ctx.addIssue({
				code: "custom",
				path: ["statusCategory"],
				message: "keepStatus cannot be combined with a category",
			});
		else if (v.keepStatus && v.statusId !== undefined)
			ctx.addIssue({
				code: "custom",
				path: ["statusId"],
				message: "keepStatus cannot be combined with a status",
			});
		else if (v.keepStatus && positions === 0)
			ctx.addIssue({
				code: "custom",
				path: ["keepStatus"],
				message: "keepStatus needs a position",
			});
		else if (
			v.statusId === undefined &&
			v.statusCategory === undefined &&
			positions === 0
		)
			ctx.addIssue({
				code: "custom",
				path: ["statusId"],
				message: "Give a status or a position",
			});
	});
export type MoveTaskInput = z.infer<typeof MoveTaskInput>;

export const ListTasksQuery = z.object({
	projectId: z.string(),
	statusId: z.string().optional(),
	parentId: z.string().optional(),
	q: trimmed(1, 200).optional(),
	cursor: z.string().optional(),
	limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type ListTasksQuery = z.infer<typeof ListTasksQuery>;

export const TaskSummaryDTO = z.object({
	id: z.string(),
	ref: z.string(),
	number: z.number(),
	projectId: z.string(),
	title: z.string(),
	statusId: z.string(),
	priority: Priority,
	assigneeIds: z.array(z.string()),
	primaryAssigneeId: z.string().nullable(),
	labelIds: z.array(z.string()),
	estimate: z.number().nullable(),
	startDate: z.string().nullable(),
	dueDate: z.string().nullable(),
	parentId: z.string().nullable(),
	type: TaskType,
	/** Null too when the epic is in the trash. */
	epicId: z.string().nullable(),
	/**
	 * Shown, never stored: the live epic of the task's (live) parent when the
	 * task has no live epic of its own and is not an epic. Null otherwise.
	 */
	parentEpicId: z.string().nullable(),
	/** The cycle the task is in (a sub-task does not inherit its parent's). */
	cycleId: z.string().nullable(),
	/** The milestone of the task; always null for guests, who do not see milestones. */
	milestoneId: z.string().nullable(),
	subtasks: z.object({ total: z.number(), done: z.number() }),
	rank: z.string(),
	createdAt: z.number(),
	updatedAt: z.number(),
	completedAt: z.number().nullable(),
	/** Present only while an agent holds the task. */
	claim: TaskClaimDTO.nullable().optional(),
	/** `true` only while the latest change to the task came through MCP; left out otherwise. */
	editedByAgent: z.boolean().optional(),
	/** Only in the answer to a write that filled a column past its WIP limit. */
	warnings: z.array(TaskWarning).optional(),
});
export type TaskSummaryDTO = z.infer<typeof TaskSummaryDTO>;

export const TaskRefDTO = z.object({
	id: z.string(),
	ref: z.string(),
	title: z.string(),
	statusCategory: StatusCategory,
	project: ProjectBriefDTO,
});
export type TaskRefDTO = z.infer<typeof TaskRefDTO>;

export const RELATION_TYPES = ["blocks", "relates", "duplicates"] as const;
export const RelationType = z.enum(RELATION_TYPES);
export type RelationType = z.infer<typeof RelationType>;

export const CreateRelationInput = z.object({
	type: RelationType,
	/** The other task: its id or `KEY-N`. */
	taskId: z.string(),
});
export type CreateRelationInput = z.infer<typeof CreateRelationInput>;

export const RelationDTO = z.object({
	id: z.string(),
	type: RelationType,
	direction: z.enum(["outgoing", "incoming"]),
	task: TaskRefDTO,
});
export type RelationDTO = z.infer<typeof RelationDTO>;

/** `fromTaskId` blocks `toTaskId`; both are live tasks of the same project. */
export const DependencyDTO = z.object({
	id: z.string(),
	fromTaskId: z.string(),
	toTaskId: z.string(),
});
export type DependencyDTO = z.infer<typeof DependencyDTO>;

/** A "blocks" relation of a project task whose other end is in another project the viewer can read. */
export const ExternalDependencyDTO = z.object({
	taskId: z.string(),
	direction: z.enum(["blocks", "blockedBy"]),
	count: z.number(),
});
export type ExternalDependencyDTO = z.infer<typeof ExternalDependencyDTO>;

export const ProjectDependenciesDTO = z.object({
	dependencies: z.array(DependencyDTO),
	external: z.array(ExternalDependencyDTO),
});
export type ProjectDependenciesDTO = z.infer<typeof ProjectDependenciesDTO>;

export const TaskDetailDTO = TaskSummaryDTO.extend({
	description: z.string(),
	createdBy: z.string().nullable(),
	project: ProjectBriefDTO,
	parent: TaskRefDTO.nullable(),
	epic: TaskRefDTO.nullable(),
	/** Only when `type` is `epic`: the live tasks linked to it. */
	epicTaskCount: z.number().optional(),
	subtaskRefs: z.array(TaskRefDTO),
	relations: z.array(RelationDTO),
	/** Relations to tasks the viewer cannot see; counted, never described. */
	hiddenRelationCount: z.number(),
	attachments: z.array(AttachmentDTO),
	/** Custom field values, only those with a value. */
	fields: z.record(z.string(), FieldValue),
	/** Whether the viewer follows the task: by hand, or as creator or assignee unless they muted it. */
	following: z.boolean(),
	/** Pull requests and commits linked from GitHub, oldest first. */
	links: z.array(TaskLinkDTO),
});
export type TaskDetailDTO = z.infer<typeof TaskDetailDTO>;

export const TaskPageDTO = z.object({
	items: z.array(TaskSummaryDTO),
	total: z.number(),
	nextCursor: z.string().nullable(),
});
export type TaskPageDTO = z.infer<typeof TaskPageDTO>;

const TASK_REF_RE = /^([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,9})$/;

export function parseTaskRef(
	s: string,
): { key: string; number: number } | null {
	const m = TASK_REF_RE.exec(s);
	if (!m?.[1] || !m[2]) return null;
	return { key: m[1].toUpperCase(), number: Number(m[2]) };
}

export function formatTaskRef(key: string, n: number): string {
	return `${key}-${n}`;
}
