import { CYCLE_WEEKS_MAX, CYCLE_WEEKS_MIN } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useUpdateProject } from "../../api/projects";
import { useT } from "../../i18n";
import { Field, Select, useToast } from "../../ui";
import { CheckRow } from "../common/CheckRow";
import { FormError } from "../common/FormError";
import { Notice } from "../common/Notice";
import { SectionHeader } from "../common/SectionHeader";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { describeError } from "../common/validation";
import { useCurrentProject } from "../projects/ProjectContext";
import settings from "../projects/settings/ProjectSettings.module.css";
import { useShell } from "../shell/ShellContext";

const WEEKS = Array.from(
	{ length: CYCLE_WEEKS_MAX - CYCLE_WEEKS_MIN + 1 },
	(_, i) => CYCLE_WEEKS_MIN + i,
);

/** Project settings → Ciclos: turn them on and say how long a new cycle lasts. A guest only reads. */
export default function CycleSettingsPage() {
	const t = useT();
	const toast = useToast();
	const project = useCurrentProject();
	const { workspace, isGuest } = useShell();
	const update = useUpdateProject(workspace?.id ?? "");
	const [error, setError] = useState<string | null>(null);
	useDocumentTitle(
		`${t("projectSettings.cycles")} · ${project.name}`,
		workspace?.name,
	);
	const readOnly = isGuest;

	async function save(patch: { cyclesEnabled?: boolean; cycleWeeks?: number }) {
		setError(null);
		try {
			await update.mutateAsync({ id: project.id, ...patch });
			toast.show({ title: t("common.saved"), tone: "success" });
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<div className={`${settings.card} ${settings.wide}`}>
			<SectionHeader
				title={t("projectSettings.cycles")}
				description={t("cycles.settings.help")}
			/>
			{readOnly ? <Notice>{t("cycles.settings.readOnly")}</Notice> : null}
			<FormError message={error} />
			<CheckRow
				checked={project.cyclesEnabled}
				disabled={readOnly || update.isPending}
				onChange={(cyclesEnabled) => void save({ cyclesEnabled })}
			>
				{t("cycles.settings.enabled")}
			</CheckRow>
			<Field
				label={t("cycles.settings.weeks")}
				hint={t("cycles.settings.weeksHelp")}
			>
				<Select
					value={String(project.cycleWeeks)}
					disabled={readOnly || update.isPending}
					onValueChange={(weeks) => void save({ cycleWeeks: Number(weeks) })}
					options={WEEKS.map((n) => ({
						value: String(n),
						label:
							n === 1
								? t("cycles.settings.weeksOne")
								: t("cycles.settings.weeksMany", { count: n }),
					}))}
				/>
			</Field>
		</div>
	);
}
