import type {
	FieldValue,
	Priority,
	ProjectDetailDTO,
	TaskDetailDTO,
	TaskType,
	TemplateDTO,
} from "@ocicat/shared";
import { useRef, useState } from "react";
import { useCustomFields } from "../../api/customFields";
import { useCreateTask } from "../../api/tasks";
import { useT } from "../../i18n";
import { useFormErrors } from "../common/useFormErrors";

const MAX_TITLE = 200;
const FIELDS = ["title", "description", "statusId", "dueDate"] as const;

/** Everything a new task is created with. */
export interface DraftValues {
	title: string;
	description: string;
	statusId: string;
	priority: Priority;
	type: TaskType;
	assigneeIds: string[];
	/** One of `assigneeIds`, or null. */
	primaryAssigneeId: string | null;
	labelIds: string[];
	estimate: number | null;
	startDate: string | null;
	dueDate: string | null;
	epicId: string | null;
	parentId: string | null;
	cycleId: string | null;
	milestoneId: string | null;
	fieldValues: Record<string, FieldValue>;
}

/** What a template fills in: the rest (status, dates, epic, parent, cycle...) is the person's. */
type TemplateValues = Pick<
	DraftValues,
	| "title"
	| "description"
	| "priority"
	| "type"
	| "assigneeIds"
	| "labelIds"
	| "estimate"
	| "fieldValues"
>;

const blankTemplateValues = (): TemplateValues => ({
	title: "",
	description: "",
	priority: "none",
	type: "task",
	assigneeIds: [],
	labelIds: [],
	estimate: null,
	fieldValues: {},
});

/** The template's part of the values as one comparable text: empty fields and the order of ids do not count. */
function fingerprint(values: TemplateValues): string {
	return JSON.stringify({
		title: values.title,
		description: values.description,
		priority: values.priority,
		type: values.type,
		estimate: values.estimate,
		assigneeIds: [...values.assigneeIds].sort(),
		labelIds: [...values.labelIds].sort(),
		fieldValues: Object.fromEntries(
			Object.entries(values.fieldValues)
				.filter(([, v]) => v !== null)
				.sort(([a], [b]) => (a < b ? -1 : 1)),
		),
	});
}

/** The first status still to start (by position), else the first one. */
export function defaultStatusId(project: ProjectDetailDTO): string {
	const statuses = [...project.statuses].sort((a, b) =>
		a.position < b.position ? -1 : 1,
	);
	return (
		(statuses.find((s) => s.category === "unstarted") ?? statuses[0])?.id ?? ""
	);
}

export interface TaskDraftState {
	values: DraftValues;
	/** Changes some values; a function gets the latest ones (for changes that build on them). */
	set(
		patch:
			| Partial<DraftValues>
			| ((values: DraftValues) => Partial<DraftValues>),
	): void;
	/** The template the values came from (it adds its sub-tasks on the server), or null. */
	template: TemplateDTO | null;
	/** Fills the values from `template` (blank when null); the person can change them all afterwards. */
	applyTemplate(template: TemplateDTO | null): void;
	/** The values with every change made so far, even one not rendered yet. */
	current(): DraftValues;
	/** The values differ from what they were last filled with (blank or a template). */
	dirty: boolean;
	/** Custom fields holding something typed that cannot be saved: the task waits. */
	invalidFields: Set<string>;
	/** Validates and creates the task; null when it was not sent or the server refused it (the errors say why). */
	submit(overrides?: { description?: string }): Promise<TaskDetailDTO | null>;
	/** "Crear otra": the values stay for the next task, the title is cleared and the template let go. */
	resetForAnother(): void;
	pending: boolean;
	errors: ReturnType<typeof useFormErrors>;
}

/**
 * The state and the rules of a task being created, apart from how it is shown: the default status,
 * templates (and whether the person changed what one filled in), the custom fields the project no
 * longer defines, and the body sent to the server (nothing that is empty).
 */
export function useTaskDraft(project: ProjectDetailDTO): TaskDraftState {
	const t = useT();
	const create = useCreateTask();
	const fieldsQuery = useCustomFields(project.id);
	const errors = useFormErrors(FIELDS);
	const [values, setValues] = useState<DraftValues>(() => ({
		...blankTemplateValues(),
		statusId: defaultStatusId(project),
		primaryAssigneeId: null,
		startDate: null,
		dueDate: null,
		epicId: null,
		parentId: null,
		cycleId: null,
		milestoneId: null,
	}));
	// The values with every change made so far, rendered or not (a key pressed right after typing
	// sends what was typed).
	const latest = useRef(values);
	const [template, setTemplate] = useState<TemplateDTO | null>(null);
	const [pending, setPending] = useState(false);
	const baseline = useRef(fingerprint(blankTemplateValues()));
	const invalidFields = useRef(new Set<string>()).current;
	const busy = useRef(false);

	function set(
		patch:
			| Partial<DraftValues>
			| ((values: DraftValues) => Partial<DraftValues>),
	) {
		const old = latest.current;
		const next = {
			...old,
			...(typeof patch === "function" ? patch(old) : patch),
		};
		// The main assignee is one of the assignees: unassigned, it is not the main one any more.
		if (
			next.primaryAssigneeId !== null &&
			!next.assigneeIds.includes(next.primaryAssigneeId)
		)
			next.primaryAssigneeId = null;
		// An epic has no epic of its own.
		if (next.type === "epic") next.epicId = null;
		latest.current = next;
		setValues(next);
	}

	function applyTemplate(chosen: TemplateDTO | null) {
		const filled: TemplateValues = chosen
			? {
					title: chosen.body.title,
					description: chosen.body.description,
					priority: chosen.body.priority,
					type: chosen.body.type,
					assigneeIds: chosen.body.assigneeIds,
					labelIds: chosen.body.labelIds,
					estimate: chosen.body.estimate,
					fieldValues: chosen.body.fields as Record<string, FieldValue>,
				}
			: blankTemplateValues();
		setTemplate(chosen);
		set(filled);
		baseline.current = fingerprint(filled);
	}

	async function submit(
		overrides: { description?: string } = {},
	): Promise<TaskDetailDTO | null> {
		if (busy.current) return null;
		const values = latest.current;
		const title = values.title.trim();
		if (title === "") {
			errors.fail({ title: t("validation.required") });
			return null;
		}
		if (title.length > MAX_TITLE) {
			errors.fail({ title: t("validation.tooLong", { max: MAX_TITLE }) });
			return null;
		}
		if (
			values.startDate !== null &&
			values.dueDate !== null &&
			values.startDate > values.dueDate
		) {
			errors.fail({ dueDate: t("task.dates.invalid") });
			return null;
		}
		// The field already says what is wrong; sending without its value would lose it.
		if (invalidFields.size > 0) return null;
		errors.clear();
		// Only what the project still defines: a field or option deleted elsewhere (also one a
		// template filled in) would make the server refuse the whole task.
		const fields = Object.fromEntries(
			Object.entries(values.fieldValues).filter(([id, v]) => {
				if (v === null) return false;
				if (!fieldsQuery.data) return true;
				const def = fieldsQuery.data.find((f) => f.id === id);
				if (!def) return false;
				return def.kind !== "select" || def.options.some((o) => o.id === v);
			}),
		);
		const optional = {
			primaryAssigneeId: values.primaryAssigneeId,
			estimate: values.estimate,
			startDate: values.startDate,
			dueDate: values.dueDate,
			epicId: values.type === "epic" ? null : values.epicId,
			parentId: values.parentId,
			cycleId: values.cycleId,
			milestoneId: values.milestoneId,
		};
		busy.current = true;
		setPending(true);
		try {
			return await create.mutateAsync({
				projectId: project.id,
				title,
				description: overrides.description ?? values.description,
				statusId: values.statusId,
				priority: values.priority,
				type: values.type,
				assigneeIds: values.assigneeIds,
				labelIds: values.labelIds,
				...Object.fromEntries(
					Object.entries(optional).filter(([, v]) => v !== null),
				),
				...(Object.keys(fields).length > 0 ? { fields } : {}),
				// The values travel explicitly; the template only adds its sub-tasks on the server.
				...(template ? { templateId: template.id } : {}),
			});
		} catch (error) {
			errors.failFrom(error);
			return null;
		} finally {
			busy.current = false;
			setPending(false);
		}
	}

	function resetForAnother() {
		// The next task starts from what the sheet shows. A template only adds its sub-tasks, so it
		// is let go: the picker says so, and the next task does not get the same sub-tasks.
		setTemplate(null);
		set({ title: "" });
	}

	return {
		values,
		set,
		template,
		applyTemplate,
		current: () => latest.current,
		dirty: fingerprint(values) !== baseline.current,
		invalidFields,
		submit,
		resetForAnother,
		pending,
		errors,
	};
}
