import {
	MILESTONE_DESCRIPTION_MAX,
	MILESTONE_NAME_MAX,
	type MilestoneDTO,
	type UpdateMilestoneInput,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { useCreateMilestone, useUpdateMilestone } from "../../api/milestones";
import { useT } from "../../i18n";
import { Button, Field, Input, Textarea } from "../../ui";
import { FormError } from "../common/FormError";
import { useFormErrors } from "../common/useFormErrors";
import styles from "./Milestones.module.css";

const FIELDS = ["name", "description", "targetDate"] as const;

/**
 * Name, description and target date (both optional) of a milestone of the workspace.
 * `milestone` undefined = a new one; an edit sends only what changed.
 */
export function MilestoneForm({
	workspaceId,
	milestone,
	onClose,
}: {
	workspaceId: string;
	milestone?: MilestoneDTO | undefined;
	onClose(): void;
}) {
	const t = useT();
	const create = useCreateMilestone(workspaceId);
	const update = useUpdateMilestone(workspaceId);
	const form = useFormErrors(FIELDS);
	const [name, setName] = useState(milestone?.name ?? "");
	const [description, setDescription] = useState(milestone?.description ?? "");
	const [targetDate, setTargetDate] = useState(milestone?.targetDate ?? "");
	const [pending, setPending] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		const cleanName = name.trim();
		const cleanDescription = description.trim();
		if (cleanName === "") return form.fail({ name: t("validation.required") });
		if (cleanName.length > MILESTONE_NAME_MAX)
			return form.fail({
				name: t("validation.tooLong", { max: MILESTONE_NAME_MAX }),
			});
		if (cleanDescription.length > MILESTONE_DESCRIPTION_MAX)
			return form.fail({
				description: t("validation.tooLong", {
					max: MILESTONE_DESCRIPTION_MAX,
				}),
			});
		form.clear();
		setPending(true);
		try {
			if (milestone) {
				const patch: Omit<UpdateMilestoneInput, "closed"> = {
					...(cleanName !== milestone.name ? { name: cleanName } : {}),
					...(cleanDescription !== milestone.description
						? { description: cleanDescription }
						: {}),
					...(targetDate !== (milestone.targetDate ?? "")
						? { targetDate: targetDate === "" ? null : targetDate }
						: {}),
				};
				if (Object.keys(patch).length > 0)
					await update.mutateAsync({ id: milestone.id, ...patch });
			} else {
				await create.mutateAsync({
					name: cleanName,
					...(cleanDescription === "" ? {} : { description: cleanDescription }),
					...(targetDate === "" ? {} : { targetDate }),
				});
			}
			onClose();
		} catch (error) {
			form.failFrom(error);
		} finally {
			setPending(false);
		}
	}

	return (
		<form
			ref={form.formRef}
			className={styles.form}
			onSubmit={submit}
			noValidate
		>
			<FormError message={form.formError} />
			<Field label={t("milestones.form.name")} error={form.fieldErrors.name}>
				<Input
					name="name"
					value={name}
					maxLength={MILESTONE_NAME_MAX}
					autoComplete="off"
					autoFocus
					onChange={(e) => setName(e.target.value)}
				/>
			</Field>
			<Field
				label={t("milestones.form.description")}
				error={form.fieldErrors.description}
			>
				<Textarea
					name="description"
					value={description}
					maxLength={MILESTONE_DESCRIPTION_MAX}
					onChange={(e) => setDescription(e.target.value)}
				/>
			</Field>
			<Field
				label={t("milestones.form.target")}
				error={form.fieldErrors.targetDate}
			>
				<Input
					type="date"
					name="targetDate"
					value={targetDate}
					onChange={(e) => setTargetDate(e.target.value)}
				/>
			</Field>
			<div className={styles.formActions}>
				<Button onClick={onClose}>{t("common.cancel")}</Button>
				<Button type="submit" variant="primary" loading={pending}>
					{milestone ? t("common.save") : t("milestones.form.create")}
				</Button>
			</div>
		</form>
	);
}
