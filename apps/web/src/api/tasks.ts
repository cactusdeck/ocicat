import type {
	AttachmentDTO,
	CreateRelationInput,
	CreateTaskInput,
	MoveTaskInput,
	RelationDTO,
	TaskDetailDTO,
	TaskRefDTO,
	TaskSummaryDTO,
	UpdateTaskInput,
} from "@ocicat/shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useWipToast } from "../features/common/useWipToast";
import { ApiError, api, upload } from "./client";
import { checked, get } from "./queries";
import { invalidateTaskSearch } from "./search";

/** Keys of single tasks; lists and counts live in `searchKeys` (api/search.ts). */
export const taskKeys = {
	detail: (id: string) => ["tasks", id] as const,
	byRef: (ws: string, ref: string) => ["workspaces", ws, "tasks", ref] as const,
	/** Without `type`, also the prefix of the comments-only list: invalidating it reaches both. */
	activity: (id: string, type?: "comment") =>
		type
			? (["tasks", id, "activity", type] as const)
			: (["tasks", id, "activity"] as const),
};

/** The body the dialog sends: every field the server defaults is spelled out. */
export type CreateTaskBody = Pick<CreateTaskInput, "projectId" | "title"> &
	Partial<
		Pick<
			CreateTaskInput,
			| "description"
			| "priority"
			| "assigneeIds"
			| "labelIds"
			| "type"
			| "epicId"
			| "fields"
			| "primaryAssigneeId"
			| "estimate"
			| "startDate"
			| "dueDate"
			| "cycleId"
			| "milestoneId"
			| "templateId"
		>
	> & { statusId?: string; parentId?: string };

export function useCreateTask() {
	const qc = useQueryClient();
	const warn = useWipToast();
	return useMutation({
		mutationFn: async (input: CreateTaskBody) =>
			checked(
				await api<TaskDetailDTO>("POST", "/tasks", input),
				(s) => s.TaskDetailDTO,
			),
		onSuccess: (task) => {
			warn(task.warnings);
			// A new sub-task changes its parent's progress.
			if (task.parentId) {
				void qc.invalidateQueries({ predicate: isCopyOf(task.parentId) });
			}
			// ...and a new task of an epic changes that epic's count.
			if (task.epicId) {
				void qc.invalidateQueries({ predicate: isCopyOf(task.epicId) });
			}
			// The lists and counts get the new row; project details carry each status' total.
			// Not awaited: the dialog closes now and the lists refresh behind it.
			void invalidateTaskSearch(qc, task.projectId);
			void qc.invalidateQueries({
				queryKey: ["workspaces"],
				predicate: (q) =>
					q.queryKey[2] === "projects" && q.queryKey[3] === "detail",
			});
		},
	});
}

// ---- task detail ----

const wsPath = (ws: string) => `/workspaces/${encodeURIComponent(ws)}`;

/** A task by its reference (`PUL-12`, or an older one); 404 means no access or no such task. */
export function useTaskByRef(ws: string | undefined, ref: string | undefined) {
	return useQuery({
		queryKey: taskKeys.byRef(ws ?? "", ref ?? ""),
		enabled: Boolean(ws) && Boolean(ref),
		queryFn: async ({ signal }) =>
			checked(
				await get<TaskDetailDTO>(
					`${wsPath(ws ?? "")}/tasks/${encodeURIComponent(ref ?? "")}`,
					signal,
				),
				(s) => s.TaskDetailDTO,
			),
	});
}

/** Fetches one task by id or reference (the pickers use it to resolve a typed `PUL-2`). */
export async function fetchTaskByRef(ws: string, ref: string) {
	return api<TaskDetailDTO>(
		"GET",
		`${wsPath(ws)}/tasks/${encodeURIComponent(ref)}`,
	);
}

/** Every cached copy of one task, whichever key it was read under. */
export const isCopyOf =
	(id: string) =>
	(q: { queryKey: readonly unknown[]; state: { data: unknown } }) => {
		const k = q.queryKey;
		const isDetail =
			(k[0] === "tasks" && k.length === 2) ||
			(k[0] === "workspaces" && k[2] === "tasks" && k.length === 4);
		return isDetail && (q.state.data as TaskDetailDTO | undefined)?.id === id;
	};

function patchCopies(
	qc: QueryClient,
	id: string,
	fn: (task: TaskDetailDTO) => TaskDetailDTO,
) {
	qc.setQueriesData<TaskDetailDTO>({ predicate: isCopyOf(id) }, (old) =>
		old ? fn(old) : old,
	);
}

/**
 * What lists and counts show: stale after any change to a task, refreshed without making anyone
 * wait. `parentIds` are the tasks whose progress, sub-task list or epic count the change touches
 * (parents and epics, the old and the new one when a task moves); their cached pages are marked
 * stale too.
 */
function refreshAround(
	qc: QueryClient,
	task: TaskDetailDTO,
	parentIds: readonly (string | null | undefined)[] = [task.parentId],
	/** False for a task that was just deleted: its history is gone, asking for it answers 404. */
	withActivity = true,
) {
	for (const parentId of new Set(parentIds)) {
		if (parentId) {
			void qc.invalidateQueries({ predicate: isCopyOf(parentId) });
		}
	}
	void invalidateTaskSearch(qc, task.projectId);
	void qc.invalidateQueries({
		queryKey: ["workspaces"],
		predicate: (q) =>
			q.queryKey[2] === "projects" && q.queryKey[3] === "detail",
	});
	// Every task of an epic reads the epic as gone (or back) when it is trashed (or restored).
	if (task.type === "epic") void invalidateTaskDetails(qc);
	if (withActivity)
		void qc.invalidateQueries({ queryKey: taskKeys.activity(task.id) });
}

/** A patch, plus the parent the screen already knows (the server only needs `parentId`). */
export type TaskPatch = UpdateTaskInput & {
	optimisticParent?: TaskRefDTO | null;
	/** The epic the screen already knows, for `epicId`. */
	optimisticEpic?: TaskRefDTO | null;
};

const FIELDS_OF_PATCH: (keyof TaskDetailDTO)[] = [
	"title",
	"description",
	"statusId",
	"priority",
	"estimate",
	"startDate",
	"dueDate",
	"parentId",
	"parent",
	"type",
	"epicId",
	"epic",
	"parentEpicId",
	"cycleId",
	"assigneeIds",
	"primaryAssigneeId",
	"labelIds",
	"fields",
];

function applyPatch(task: TaskDetailDTO, patch: TaskPatch): TaskDetailDTO {
	const next: TaskDetailDTO = { ...task };
	if (patch.title !== undefined) next.title = patch.title;
	if (patch.description !== undefined) next.description = patch.description;
	if (patch.statusId !== undefined) next.statusId = patch.statusId;
	if (patch.priority !== undefined) next.priority = patch.priority;
	if (patch.estimate !== undefined) next.estimate = patch.estimate;
	if (patch.startDate !== undefined) next.startDate = patch.startDate;
	if (patch.dueDate !== undefined) next.dueDate = patch.dueDate;
	if (patch.parentId !== undefined) {
		next.parentId = patch.parentId;
		next.parent =
			patch.parentId === null ? null : (patch.optimisticParent ?? task.parent);
	}
	if (patch.type !== undefined) next.type = patch.type;
	if (patch.cycleId !== undefined) next.cycleId = patch.cycleId;
	if (patch.epicId !== undefined) {
		next.epicId = patch.epicId;
		next.epic =
			patch.epicId === null ? null : (patch.optimisticEpic ?? task.epic);
	}
	// An epic of its own (or being an epic) hides the parent's; the answer says the rest.
	if ((patch.epicId ?? null) !== null || patch.type === "epic")
		next.parentEpicId = null;
	if (patch.fields !== undefined) {
		const merged = { ...task.fields };
		for (const [id, value] of Object.entries(patch.fields)) {
			if (value === null) delete merged[id];
			else merged[id] = value;
		}
		next.fields = merged;
	}
	if (patch.addAssigneeIds || patch.removeAssigneeIds) {
		const removed = new Set(patch.removeAssigneeIds ?? []);
		next.assigneeIds = [
			...new Set([...task.assigneeIds, ...(patch.addAssigneeIds ?? [])]),
		].filter((id) => !removed.has(id));
	}
	if (patch.primaryAssigneeId !== undefined) {
		next.primaryAssigneeId = patch.primaryAssigneeId;
	} else if (
		next.primaryAssigneeId !== null &&
		!next.assigneeIds.includes(next.primaryAssigneeId)
	) {
		next.primaryAssigneeId = null;
	}
	if (patch.addLabelIds || patch.removeLabelIds) {
		const removed = new Set(patch.removeLabelIds ?? []);
		next.labelIds = [
			...new Set([...task.labelIds, ...(patch.addLabelIds ?? [])]),
		].filter((id) => !removed.has(id));
	}
	return next;
}

/**
 * Changes a task. The screen shows the change at once; when the server refuses, only the fields
 * this patch touched go back to what they were and the error reaches the caller.
 */
export function useUpdateTask(task: TaskDetailDTO) {
	const qc = useQueryClient();
	const warn = useWipToast();
	const key = ["task-update", task.id] as const;
	return useMutation({
		mutationKey: key,
		mutationFn: async ({
			optimisticParent: _parent,
			optimisticEpic: _epic,
			...patch
		}: TaskPatch) =>
			checked(
				await api<TaskDetailDTO>("PATCH", `/tasks/${task.id}`, patch),
				(s) => s.TaskDetailDTO,
			),
		onMutate: async (patch) => {
			await qc.cancelQueries({ predicate: isCopyOf(task.id) });
			const before = qc
				.getQueriesData<TaskDetailDTO>({ predicate: isCopyOf(task.id) })
				.find(([, data]) => data)?.[1];
			patchCopies(qc, task.id, (old) => applyPatch(old, patch));
			return { before };
		},
		onError: (_error, _patch, context) => {
			const before = context?.before;
			if (!before) return;
			const touched = FIELDS_OF_PATCH.filter(
				(field) => before[field] !== undefined,
			);
			patchCopies(qc, task.id, (old) => {
				const reverted = { ...old } as Record<string, unknown>;
				// Only what this patch changed goes back; other edits in flight stay.
				for (const field of touched) {
					if (field === "fields") continue;
					if (changedBy(_patch, field)) reverted[field] = before[field];
				}
				// Custom fields go back one by one: another field's edit in flight stays.
				if (_patch.fields) {
					const back = { ...old.fields };
					for (const id of Object.keys(_patch.fields)) {
						const previous = before.fields[id];
						if (previous === undefined) delete back[id];
						else back[id] = previous;
					}
					reverted.fields = back;
				}
				return reverted as unknown as TaskDetailDTO;
			});
		},
		onSuccess: (answer) => warn(answer.warnings),
		onSettled: (_data, _error, patch, context) => {
			// With other edits of this task still on their way, their answers will refresh it.
			if (qc.isMutating({ mutationKey: key }) <= 1) {
				void qc.invalidateQueries({ predicate: isCopyOf(task.id) });
			}
			// The epics a task leaves or joins count their tasks: their copies are stale too. Its
			// sub-tasks show its epic as their parent's, so theirs are too when the epic may change.
			const epicMoves = patch.epicId !== undefined || patch.type !== undefined;
			refreshAround(qc, task, [
				task.parentId,
				patch.parentId,
				context?.before?.parentId,
				task.epicId,
				patch.epicId,
				context?.before?.epicId,
				...(epicMoves ? task.subtaskRefs.map((r) => r.id) : []),
			]);
		},
	});
}

function changedBy(patch: TaskPatch, field: keyof TaskDetailDTO): boolean {
	switch (field) {
		case "assigneeIds":
			return Boolean(patch.addAssigneeIds || patch.removeAssigneeIds);
		case "labelIds":
			return Boolean(patch.addLabelIds || patch.removeLabelIds);
		case "primaryAssigneeId":
			return (
				patch.primaryAssigneeId !== undefined ||
				Boolean(patch.removeAssigneeIds)
			);
		case "parent":
			return patch.parentId !== undefined;
		case "epic":
			return patch.epicId !== undefined;
		case "parentEpicId":
			return patch.epicId !== undefined || patch.type !== undefined;
		default:
			return (patch as Record<string, unknown>)[field] !== undefined;
	}
}

/**
 * Every cached copy of a task detail (by id and by reference) is stale: a change that reaches many
 * tasks at once (a status, a project key) cannot patch them one by one.
 */
export function invalidateTaskDetails(qc: QueryClient) {
	return Promise.all([
		qc.invalidateQueries({ queryKey: ["tasks"] }),
		qc.invalidateQueries({
			predicate: (q) =>
				q.queryKey[0] === "workspaces" &&
				q.queryKey[2] === "tasks" &&
				q.queryKey.length === 4,
		}),
	]);
}

export function useMoveTask() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, ...body }: { id: string } & MoveTaskInput) =>
			// The answer is the task, with `warnings` when it filled a column past its WIP limit.
			api<TaskSummaryDTO | undefined>("POST", `/tasks/${id}/move`, body),
		onSuccess: () => {
			void invalidateTaskDetails(qc);
			// Searches and counts are refreshed once, by `useBoardMove`, after the optimistic picture.
			// The status totals live in the project details.
			void qc.invalidateQueries({
				queryKey: ["workspaces"],
				predicate: (q) =>
					q.queryKey[2] === "projects" && q.queryKey[3] === "detail",
			});
		},
	});
}

/**
 * Changes a task shown only as a card or a row (no detail on screen), as the board's lanes do: the
 * caller draws the change itself and refreshes the lists; copies of the task's detail go stale.
 */
export function usePatchTask() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id, ...patch }: { id: string } & UpdateTaskInput) =>
			checked(
				await api<TaskDetailDTO>("PATCH", `/tasks/${id}`, patch),
				(s) => s.TaskDetailDTO,
			),
		onSuccess: () => {
			void invalidateTaskDetails(qc);
		},
	});
}

/**
 * References of tasks this person deleted (or is deleting): a screen that still names one asks the
 * server, gets a 404 and must not say "not found" about something it just removed. Outside React
 * on purpose: the screen that asks may not be the one that deleted.
 */
const deletedRefs = new Set<string>();
export const wasDeletedHere = (ref: string | null) =>
	ref !== null && deletedRefs.has(ref.toUpperCase());
/** The screen that was closing is gone: a later visit to a deleted reference says "not found". */
export const forgetDeletedHere = () => deletedRefs.clear();

export function useDeleteTask() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (task: TaskDetailDTO) => {
			deletedRefs.add(task.ref.toUpperCase());
			return api<void>("DELETE", `/tasks/${task.id}`).catch((error) => {
				deletedRefs.delete(task.ref.toUpperCase());
				throw error;
			});
		},
		onSuccess: (_void, task) => {
			qc.removeQueries({ predicate: isCopyOf(task.id) });
			refreshAround(qc, task, [task.parentId], false);
		},
	});
}

export function useRestoreTask() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (id: string) =>
			checked(
				await api<TaskDetailDTO>("POST", `/tasks/${id}/restore`),
				(s) => s.TaskDetailDTO,
			),
		onSuccess: (task) => {
			deletedRefs.delete(task.ref.toUpperCase());
			refreshAround(qc, task);
		},
	});
}

/** Relations show on both tasks, so every cached task is marked stale (the open one refetches quietly). */
const refreshRelations = (qc: QueryClient) => {
	void qc.invalidateQueries({
		predicate: (q) =>
			(q.queryKey[0] === "tasks" && q.queryKey.length === 2) ||
			(q.queryKey[0] === "workspaces" &&
				q.queryKey[2] === "tasks" &&
				q.queryKey.length === 4),
	});
};

export function useAddRelation(taskId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: CreateRelationInput) =>
			checked(
				await api<RelationDTO>("POST", `/tasks/${taskId}/relations`, input),
				(s) => s.RelationDTO,
			),
		onSuccess: (relation) => {
			patchCopies(qc, taskId, (old) => ({
				...old,
				relations: [...old.relations, relation],
			}));
			refreshRelations(qc);
			void qc.invalidateQueries({ queryKey: taskKeys.activity(taskId) });
		},
	});
}

export function useRemoveRelation(taskId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (relationId: string) => {
			try {
				await api<void>("DELETE", `/relations/${relationId}`);
			} catch (error) {
				// Already gone (another click or another person got there first): that is the wanted state.
				if (!(error instanceof ApiError && error.status === 404)) throw error;
			}
		},
		onSuccess: (_void, relationId) => {
			patchCopies(qc, taskId, (old) => ({
				...old,
				relations: old.relations.filter((r) => r.id !== relationId),
			}));
			refreshRelations(qc);
			void qc.invalidateQueries({ queryKey: taskKeys.activity(taskId) });
		},
	});
}

export function useUploadAttachment(taskId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ file, name }: { file: Blob; name: string }) =>
			checked(
				await upload<AttachmentDTO>(`/tasks/${taskId}/attachments`, file, name),
				(s) => s.AttachmentDTO,
			),
		onSuccess: (attachment) => {
			patchCopies(qc, taskId, (old) => ({
				...old,
				attachments: [...old.attachments, attachment],
			}));
			void qc.invalidateQueries({ queryKey: taskKeys.activity(taskId) });
		},
	});
}

/**
 * Uploads a file to a task outside any screen (a task just created, whose sheet may be gone by
 * then): the cached copies of the task get the file, as with `useUploadAttachment`.
 */
export async function uploadTaskAttachment(
	qc: QueryClient,
	taskId: string,
	file: Blob,
	name: string,
): Promise<AttachmentDTO> {
	const attachment = await checked(
		await upload<AttachmentDTO>(`/tasks/${taskId}/attachments`, file, name),
		(s) => s.AttachmentDTO,
	);
	patchCopies(qc, taskId, (old) =>
		old.attachments.some((a) => a.id === attachment.id)
			? old
			: { ...old, attachments: [...old.attachments, attachment] },
	);
	void qc.invalidateQueries({ queryKey: taskKeys.activity(taskId) });
	return attachment;
}

/** Writes a task's description outside any screen; the cached copies of the task take the answer. */
export async function patchTaskDescription(
	qc: QueryClient,
	taskId: string,
	description: string,
): Promise<TaskDetailDTO> {
	const task = await checked(
		await api<TaskDetailDTO>("PATCH", `/tasks/${taskId}`, { description }),
		(s) => s.TaskDetailDTO,
	);
	patchCopies(qc, taskId, (old) => ({
		...old,
		description: task.description,
		updatedAt: task.updatedAt,
	}));
	void qc.invalidateQueries({ queryKey: taskKeys.activity(taskId) });
	return task;
}

export function useDeleteAttachment(taskId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", `/attachments/${id}`),
		onSuccess: (_void, id) => {
			patchCopies(qc, taskId, (old) => ({
				...old,
				attachments: old.attachments.filter((a) => a.id !== id),
			}));
			void qc.invalidateQueries({ queryKey: taskKeys.activity(taskId) });
		},
	});
}
