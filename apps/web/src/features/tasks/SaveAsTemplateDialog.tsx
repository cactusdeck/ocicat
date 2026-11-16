import {
	MAX_TEMPLATE_SUBTASKS,
	type TaskDetailDTO,
	type TemplateBody,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, useEffect, useState } from "react";
import { useCreateTemplate } from "../../api/templates";
import { useT } from "../../i18n";
import {
	Button,
	Dialog,
	type DialogProps,
	Field,
	Input,
	useToast,
} from "../../ui";
import { FormError } from "../common/FormError";
import { describeError } from "../common/validation";

const MAX_NAME = 50;

/** What a template keeps of a task: its values and the titles of its sub-tasks (no status, dates or people-of-the-moment). */
export function templateBodyOf(task: TaskDetailDTO): TemplateBody {
	return {
		type: task.type,
		title: task.title,
		description: task.description,
		priority: task.priority,
		labelIds: task.labelIds,
		assigneeIds: task.assigneeIds,
		estimate: task.estimate,
		fields: task.fields,
		subtasks: task.subtaskRefs
			.slice(0, MAX_TEMPLATE_SUBTASKS)
			.map((sub) => sub.title),
	};
}

/** Asks for a name and saves the task as a template of its project. */
export function SaveAsTemplateDialog({
	task,
	...dialog
}: { task: TaskDetailDTO } & Pick<
	DialogProps,
	"open" | "onOpenChange" | "returnFocusTo"
>) {
	const t = useT();
	const toast = useToast();
	const create = useCreateTemplate(task.projectId);
	const [name, setName] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	// Every opening starts from the task's title.
	useEffect(() => {
		if (dialog.open) {
			setName(task.title.slice(0, MAX_NAME));
			setError(null);
		}
	}, [dialog.open, task.title]);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		const clean = name.trim();
		if (clean === "") return setError(t("validation.required"));
		setError(null);
		setPending(true);
		try {
			await create.mutateAsync({ name: clean, body: templateBodyOf(task) });
			dialog.onOpenChange(false);
			toast.show({
				title: t("templates.saved", { name: clean }),
				tone: "success",
			});
		} catch (e) {
			setError(describeError(e).form ?? t("errors.generic"));
		} finally {
			setPending(false);
		}
	}

	return (
		<Dialog
			{...dialog}
			title={t("templates.saveAs")}
			description={t("templates.saveAs.help")}
		>
			<form onSubmit={submit} noValidate>
				<FormError message={error} />
				<Field label={t("templates.form.name")} required>
					<Input
						value={name}
						maxLength={MAX_NAME}
						autoComplete="off"
						autoFocus
						onChange={(e) => setName(e.target.value)}
					/>
				</Field>
				<Button type="submit" variant="primary" loading={pending}>
					{t("common.save")}
				</Button>
			</form>
		</Dialog>
	);
}
