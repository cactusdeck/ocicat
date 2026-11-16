import {
	CYCLE_NAME_MAX,
	type CycleDTO,
	type ProjectDetailDTO,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { useCreateCycle, useUpdateCycle } from "../../api/cycles";
import { todayISO } from "../../api/today";
import { useT } from "../../i18n";
import { Button, Field, Input } from "../../ui";
import { FormError } from "../common/FormError";
import { useFormErrors } from "../common/useFormErrors";
import styles from "./Cycles.module.css";
import { proposeDates } from "./cycleModel";

const FIELDS = ["name", "startDate", "endDate"] as const;

/**
 * Name (optional) and dates of a cycle. A new one starts with the dates the project would give it:
 * the day after its last cycle and as many weeks as the project says. `cycle` undefined = a new one.
 */
export function CycleForm({
	project,
	cycles,
	cycle,
	onClose,
}: {
	project: ProjectDetailDTO;
	cycles: readonly CycleDTO[];
	cycle?: CycleDTO | undefined;
	onClose(): void;
}) {
	const t = useT();
	const create = useCreateCycle(project.id);
	const update = useUpdateCycle(project.id);
	const form = useFormErrors(FIELDS);
	const [proposal] = useState(() =>
		proposeDates(cycles, project.cycleWeeks, todayISO()),
	);
	const [name, setName] = useState(cycle?.name ?? "");
	const [startDate, setStartDate] = useState(
		cycle?.startDate ?? proposal.startDate,
	);
	const [endDate, setEndDate] = useState(cycle?.endDate ?? proposal.endDate);
	const [pending, setPending] = useState(false);
	// A cycle that is closed keeps its dates.
	const frozen = cycle?.state === "closed";

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		const clean = name.trim();
		if (clean.length > CYCLE_NAME_MAX)
			return form.fail({
				name: t("validation.tooLong", { max: CYCLE_NAME_MAX }),
			});
		if (startDate === "")
			return form.fail({ startDate: t("validation.required") });
		if (endDate === "") return form.fail({ endDate: t("validation.required") });
		if (endDate < startDate)
			return form.fail({ endDate: t("cycles.form.endBeforeStart") });
		form.clear();
		setPending(true);
		try {
			if (cycle) {
				// Only what changed: repeating the dates would count as a change of dates.
				const patch = {
					...(clean !== (cycle.name ?? "") ? { name: clean } : {}),
					...(startDate !== cycle.startDate ? { startDate } : {}),
					...(endDate !== cycle.endDate ? { endDate } : {}),
				};
				if (Object.keys(patch).length > 0)
					await update.mutateAsync({ id: cycle.id, ...patch });
			} else {
				await create.mutateAsync({
					...(clean === "" ? {} : { name: clean }),
					startDate,
					endDate,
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
			<Field label={t("cycles.form.name")} error={form.fieldErrors.name}>
				<Input
					name="name"
					value={name}
					maxLength={CYCLE_NAME_MAX}
					autoComplete="off"
					autoFocus
					onChange={(e) => setName(e.target.value)}
				/>
			</Field>
			<div className={styles.dates}>
				<Field
					label={t("cycles.form.start")}
					error={form.fieldErrors.startDate}
				>
					<Input
						type="date"
						name="startDate"
						value={startDate}
						disabled={frozen}
						onChange={(e) => setStartDate(e.target.value)}
					/>
				</Field>
				<Field label={t("cycles.form.end")} error={form.fieldErrors.endDate}>
					<Input
						type="date"
						name="endDate"
						value={endDate}
						disabled={frozen}
						onChange={(e) => setEndDate(e.target.value)}
					/>
				</Field>
			</div>
			<div className={styles.formActions}>
				<Button onClick={onClose}>{t("common.cancel")}</Button>
				<Button type="submit" variant="primary" loading={pending}>
					{cycle ? t("common.save") : t("cycles.form.create")}
				</Button>
			</div>
		</form>
	);
}
