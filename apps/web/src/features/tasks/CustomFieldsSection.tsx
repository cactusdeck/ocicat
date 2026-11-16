import type { PersonDTO, TaskDetailDTO } from "@cactusdeck/pulso-shared";
import { useCustomFields } from "../../api/customFields";
import type { TaskPatch } from "../../api/tasks";
import { FieldControl } from "./FieldControl";
import styles from "./TaskDetail.module.css";

/** The custom fields of the task's project, each one saving at once. Draws nothing when the project has none. */
export function CustomFieldsSection({
	task,
	people,
	readOnly,
	onChange,
}: {
	task: TaskDetailDTO;
	people: readonly PersonDTO[];
	readOnly: boolean;
	onChange(patch: TaskPatch): void;
}) {
	const fields = useCustomFields(task.projectId).data ?? [];
	if (fields.length === 0) return null;
	return (
		<>
			{fields.map((field) => (
				<div key={field.id} className={styles.property}>
					<FieldControl
						field={field}
						value={task.fields[field.id]}
						people={people}
						disabled={readOnly}
						onCommit={(value) => onChange({ fields: { [field.id]: value } })}
					/>
				</div>
			))}
		</>
	);
}
