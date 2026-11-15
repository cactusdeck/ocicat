import {
	type AgentDTO,
	type ColorName,
	CreateAgentInput,
	type ProjectDTO,
	UpdateAgentInput,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, useEffect, useState } from "react";
import { useCreateAgent, useUpdateAgent } from "../../api/agents";
import { useT } from "../../i18n";
import {
	Button,
	ColorPicker,
	Dialog,
	Field,
	Input,
	MultiPicker,
} from "../../ui";
import { FormError } from "../common/FormError";
import { describeError, validate } from "../common/validation";
import styles from "./Agents.module.css";

/** Name and colour of an agent member; a new one also says which projects it joins. */
export function AgentDialog({
	open,
	onOpenChange,
	workspaceId,
	projects,
	agent,
	onCreated,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	workspaceId: string;
	projects: ProjectDTO[];
	/** Present: edit it. Absent: create a new one. */
	agent?: AgentDTO | undefined;
	onCreated?(agent: AgentDTO): void;
}) {
	const t = useT();
	const create = useCreateAgent(workspaceId);
	const update = useUpdateAgent(workspaceId);
	const [name, setName] = useState("");
	const [color, setColor] = useState<ColorName>("green");
	const [picked, setPicked] = useState<string[]>([]);
	const [invalid, setInvalid] = useState<Record<string, string>>({});
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setName(agent?.name ?? "");
		setColor(agent?.avatarColor ?? "green");
		setPicked([]);
		setInvalid({});
		setError(null);
	}, [open, agent]);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setError(null);
		const result = agent
			? validate(UpdateAgentInput, { name, avatarColor: color }, ["name"])
			: validate(
					CreateAgentInput,
					{ workspaceId, name, avatarColor: color, projectIds: picked },
					["name"],
				);
		if (!result.ok) {
			setInvalid(result.errors);
			return;
		}
		setInvalid({});
		try {
			if (agent) {
				await update.mutateAsync({ id: agent.id, name, avatarColor: color });
			} else {
				const { workspaceId: _ws, ...input } = result.data as CreateAgentInput;
				onCreated?.(await create.mutateAsync(input));
			}
			onOpenChange(false);
		} catch (e) {
			const described = describeError(e, { fields: ["name", "projectIds"] });
			if (described.field)
				setInvalid({ [described.field.name]: described.field.message });
			else setError(described.form ?? t("errors.generic"));
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			title={agent ? t("agentDialog.editTitle") : t("agentDialog.createTitle")}
			description={agent ? undefined : t("agentDialog.createDescription")}
			footer={
				<>
					<Button onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						type="submit"
						form="agent-form"
						variant="primary"
						loading={create.isPending || update.isPending}
					>
						{agent
							? t("agentDialog.submitEdit")
							: t("agentDialog.submitCreate")}
					</Button>
				</>
			}
		>
			<form
				id="agent-form"
				className={styles.form}
				onSubmit={submit}
				noValidate
			>
				<FormError message={error} />
				<Field label={t("agentDialog.name")} error={invalid.name} required>
					<Input
						value={name}
						maxLength={60}
						autoComplete="off"
						placeholder={t("agentDialog.namePlaceholder")}
						onChange={(e) => setName(e.target.value)}
					/>
				</Field>
				<fieldset className={styles.fieldset}>
					<legend className={styles.legend}>{t("agentDialog.color")}</legend>
					<ColorPicker
						value={color}
						onChange={setColor}
						aria-label={t("agentDialog.color")}
					/>
				</fieldset>
				{agent ? null : (
					<Field
						label={t("agentDialog.projects")}
						hint={t("agentDialog.projectsHelp")}
						error={invalid.projectIds}
					>
						<MultiPicker
							label={t("agentDialog.projectsPicker")}
							filterPlaceholder={t("agents.projects.filter")}
							emptyText={t("agents.projects.empty")}
							items={projects.map((p) => ({
								id: p.id,
								label: `${p.name} (${p.key})`,
							}))}
							selected={picked}
							onToggle={(id, on) =>
								setPicked((cur) =>
									on ? [...cur, id] : cur.filter((x) => x !== id),
								)
							}
						/>
					</Field>
				)}
			</form>
		</Dialog>
	);
}
