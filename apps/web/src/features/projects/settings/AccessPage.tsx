import type {
	MemberDTO,
	ProjectAccessDTO,
	ProjectVisibility,
} from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useProjectAccess, useSetProjectAccess } from "../../../api/projects";
import { useMembers, useTeams } from "../../../api/queries";
import { useT } from "../../../i18n";
import { Avatar, Button, Field, MultiPicker, useToast } from "../../../ui";
import { CheckRow } from "../../common/CheckRow";
import { FormError } from "../../common/FormError";
import { Notice } from "../../common/Notice";
import { SectionHeader } from "../../common/SectionHeader";
import { Skeleton } from "../../common/Skeleton";
import { ErrorState } from "../../common/states";
import { useDocumentTitle } from "../../common/useDocumentTitle";
import { describeError } from "../../common/validation";
import { useShell } from "../../shell/ShellContext";
import { useCurrentProject } from "../ProjectContext";
import styles from "./ProjectSettings.module.css";

/** Who can see the project: everyone in the space, or the chosen teams and people. */
export default function AccessPage() {
	const t = useT();
	const project = useCurrentProject();
	const { workspace } = useShell();
	const access = useProjectAccess(project.id);
	useDocumentTitle(
		`${t("projectSettings.access")} · ${project.name}`,
		workspace?.name,
	);
	return (
		<div className={`${styles.card} ${styles.wide}`}>
			<SectionHeader
				title={t("projectSettings.access")}
				description={t("access.help")}
			/>
			{access.isError ? (
				<ErrorState
					message={t("access.loadError")}
					onRetry={() => access.refetch()}
				/>
			) : access.data ? (
				<AccessForm key={project.id} saved={access.data} />
			) : (
				<div aria-busy="true">
					<Skeleton width="60%" height={20} />
				</div>
			)}
		</div>
	);
}

function AccessForm({ saved }: { saved: ProjectAccessDTO }) {
	const t = useT();
	const toast = useToast();
	const project = useCurrentProject();
	const { workspace } = useShell();
	const ws = workspace?.id ?? "";
	const teams = useTeams(ws);
	const members = useMembers(ws);
	const save = useSetProjectAccess(ws, project.id);
	const [visibility, setVisibility] = useState<ProjectVisibility>(
		saved.visibility,
	);
	const [teamIds, setTeamIds] = useState(saved.teamIds);
	const [memberIds, setMemberIds] = useState(saved.memberIds);
	const [error, setError] = useState<string | null>(null);
	const byId = new Map<string, MemberDTO>(
		(members.data ?? []).map((m) => [m.user.id, m]),
	);
	const restricted = visibility === "restricted";

	const toggle = (list: string[], id: string, on: boolean) =>
		on ? [...new Set([...list, id])] : list.filter((x) => x !== id);

	async function submit() {
		setError(null);
		try {
			const result = await save.mutateAsync({ visibility, teamIds, memberIds });
			// The server may have added the person saving, so show what it kept.
			setVisibility(result.visibility);
			setTeamIds(result.teamIds);
			setMemberIds(result.memberIds);
			toast.show({ title: t("common.saved"), tone: "success" });
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	const options = (["workspace", "restricted"] as const).map((value) => (
		<label key={value} className={styles.radio}>
			<input
				type="radio"
				name="access-visibility"
				value={value}
				checked={visibility === value}
				aria-describedby={`access-${value}-help`}
				onChange={() => setVisibility(value)}
			/>
			<span className={styles.radioText}>
				{t(`access.visibility.${value}`)}
				<span id={`access-${value}-help`} className={styles.help}>
					{t(`access.visibility.${value}.help`)}
				</span>
			</span>
		</label>
	));

	return (
		<>
			<FormError message={error} />
			<fieldset className={styles.fieldset}>
				<legend className={styles.legend}>{t("access.visibility")}</legend>
				{options}
			</fieldset>
			{restricted ? (
				<fieldset className={styles.fieldset}>
					<legend className={styles.legend}>{t("access.teams")}</legend>
					{teams.data && teams.data.length === 0 ? (
						<p className={styles.help}>{t("access.noTeams")}</p>
					) : (
						<div className={styles.checks}>
							{(teams.data ?? []).map((team) => (
								<CheckRow
									key={team.id}
									checked={teamIds.includes(team.id)}
									onChange={(on) => setTeamIds(toggle(teamIds, team.id, on))}
								>
									{team.name}
								</CheckRow>
							))}
						</div>
					)}
				</fieldset>
			) : (
				<Notice>{t("access.workspaceNote")}</Notice>
			)}
			<fieldset className={styles.fieldset}>
				<legend className={styles.legend}>{t("access.people")}</legend>
				{memberIds.length === 0 ? (
					<p className={styles.help}>{t("access.noPeople")}</p>
				) : (
					<ul className={styles.list}>
						{memberIds.map((id) => {
							const member = byId.get(id);
							const name = member?.user.name ?? t("tasks.row.unknownPerson");
							return (
								<li key={id} className={styles.row}>
									<span className={`${styles.person} ${styles.grow}`}>
										<Avatar
											name={name}
											src={member?.user.avatarUrl ?? null}
											agent={member?.user.kind === "agent"}
											size="sm"
											decorative
										/>
										{name}
										{member ? (
											<span className={styles.personRole}>
												{t(`role.${member.role}`)}
											</span>
										) : null}
									</span>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("access.removeOf", { name })}
										onClick={() => setMemberIds(toggle(memberIds, id, false))}
									>
										{t("access.remove")}
									</Button>
								</li>
							);
						})}
					</ul>
				)}
				<Field label={t("access.addPerson")}>
					<MultiPicker
						label={t("access.addPerson")}
						filterPlaceholder={t("access.filter")}
						emptyText={t("access.noMatches")}
						items={(members.data ?? [])
							// Whole space: members already see the project, only guests need a grant.
							.filter((m) =>
								restricted ? m.role !== "admin" : m.role === "guest",
							)
							.map((m) => ({
								id: m.user.id,
								label: m.user.name,
								...(m.role === "guest" ? { hint: t("role.guest") } : {}),
								leading: (
									<Avatar
										name={m.user.name}
										src={m.user.avatarUrl}
										agent={m.user.kind === "agent"}
										size="sm"
										decorative
									/>
								),
							}))}
						selected={memberIds}
						onToggle={(id, on) => setMemberIds(toggle(memberIds, id, on))}
					/>
				</Field>
			</fieldset>
			<div className={styles.actions}>
				<Button variant="primary" loading={save.isPending} onClick={submit}>
					{t("access.save")}
				</Button>
			</div>
		</>
	);
}
