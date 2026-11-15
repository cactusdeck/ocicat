import { AGENT_INSTRUCTIONS_MAX } from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { useSetAgentInstructions } from "../../../api/agents";
import { useT } from "../../../i18n";
import { Button, Field, Textarea, useToast } from "../../../ui";
import styles from "../../agents/Agents.module.css";
import { FormError } from "../../common/FormError";
import { SectionHeader } from "../../common/SectionHeader";
import { useDocumentTitle } from "../../common/useDocumentTitle";
import { describeError } from "../../common/validation";
import { useShell } from "../../shell/ShellContext";
import { useCurrentProject } from "../ProjectContext";
import settings from "./ProjectSettings.module.css";

/** What agents read when they open this project (`get_context`): Markdown, up to 20,000 characters. */
export default function AgentInstructions() {
	const t = useT();
	const project = useCurrentProject();
	const { workspace } = useShell();
	useDocumentTitle(
		`${t("projectSettings.agents")} · ${project.name}`,
		workspace?.name,
	);
	if (!workspace) return null;
	return (
		<InstructionsForm
			key={`${project.id}:${project.agentInstructions ?? ""}`}
			workspaceId={workspace.id}
			projectId={project.id}
			initial={project.agentInstructions ?? ""}
		/>
	);
}

function InstructionsForm({
	workspaceId,
	projectId,
	initial,
}: {
	workspaceId: string;
	projectId: string;
	initial: string;
}) {
	const t = useT();
	const toast = useToast();
	const save = useSetAgentInstructions(workspaceId);
	const [text, setText] = useState(initial);
	const [error, setError] = useState<string | null>(null);
	const tooLong = text.length > AGENT_INSTRUCTIONS_MAX;

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (tooLong || save.isPending) return;
		setError(null);
		try {
			await save.mutateAsync({ id: projectId, text });
			toast.show({ title: t("agentInstructions.saved"), tone: "success" });
		} catch (e) {
			setError(describeError(e).form ?? t("errors.generic"));
		}
	}

	return (
		<div className={settings.stack}>
			<section className={settings.card}>
				<SectionHeader
					title={t("agentInstructions.title")}
					description={t("agentInstructions.description")}
				/>
				<form className={styles.form} onSubmit={submit} noValidate>
					<FormError message={error} />
					<Field
						label={t("agentInstructions.label")}
						error={
							tooLong
								? t("validation.tooLong", { max: AGENT_INSTRUCTIONS_MAX })
								: undefined
						}
						hint={t("agentInstructions.count", {
							n: text.length,
							max: AGENT_INSTRUCTIONS_MAX,
						})}
					>
						<Textarea
							rows={12}
							value={text}
							spellCheck
							onChange={(e) => setText(e.target.value)}
						/>
					</Field>
					<div>
						<Button
							type="submit"
							variant="primary"
							loading={save.isPending}
							disabled={tooLong || text === initial}
						>
							{t("common.save")}
						</Button>
					</div>
				</form>
			</section>
		</div>
	);
}
