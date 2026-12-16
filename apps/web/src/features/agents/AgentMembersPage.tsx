import type { AgentDTO } from "@ocicat/shared";
import { useState } from "react";
import { useAgents, useSetAgentDisabled } from "../../api/agents";
import { useProjects } from "../../api/projects";
import { useT } from "../../i18n";
import { Avatar, Button, useToast } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { SectionHeader } from "../common/SectionHeader";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import { AgentDialog } from "./AgentDialog";
import styles from "./Agents.module.css";
import { AgentTokens } from "./AgentTokens";
import { AgentWebhook } from "./AgentWebhook";
import { TestConnection } from "./TestConnection";
import { UnattributedTokens } from "./UnattributedTokens";

/** Settings → Agent members (admins): make agents, give them tokens and a webhook, disable them. */
export default function AgentMembersPage() {
	const t = useT();
	const toast = useToast();
	const { workspace } = useShell();
	const ws = workspace?.id ?? "";
	const agents = useAgents(workspace?.id);
	const projects = useProjects(workspace?.id);
	const setDisabled = useSetAgentDisabled(ws);
	const [creating, setCreating] = useState(false);
	const [editing, setEditing] = useState<AgentDTO | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	const disabling = useTargetDialog<AgentDTO>();
	const [dialogError, setDialogError] = useState<string | null>(null);
	useDocumentTitle(t("settings.nav.agentMembers"), workspace?.name);
	if (!workspace) return null;

	async function toggle(agent: AgentDTO, disabled: boolean) {
		try {
			await setDisabled.mutateAsync({ id: agent.id, disabled });
			toast.show({
				title: t(
					disabled ? "agentMembers.disabledDone" : "agentMembers.enabledDone",
					{ name: agent.name },
				),
				tone: "success",
			});
			return true;
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
			return false;
		}
	}

	async function confirmDisable() {
		const agent = disabling.item;
		if (!agent) return;
		setDialogError(null);
		try {
			await setDisabled.mutateAsync({ id: agent.id, disabled: true });
			toast.show({
				title: t("agentMembers.disabledDone", { name: agent.name }),
				tone: "success",
			});
			disabling.finish();
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	const list = agents.data;
	return (
		<section>
			<SectionHeader
				title={t("agentMembers.title")}
				description={t("agentMembers.description")}
				actions={
					<Button variant="primary" onClick={() => setCreating(true)}>
						{t("agentMembers.create")}
					</Button>
				}
			/>
			<UnattributedTokens workspaceId={ws} />
			{agents.isError ? (
				<ErrorState
					message={t("agentMembers.loadError")}
					onRetry={() => agents.refetch()}
				/>
			) : list && list.length === 0 ? (
				<EmptyState
					title={t("agentMembers.empty.title")}
					description={t("agentMembers.empty.description")}
				/>
			) : (
				<ul
					className={styles.agents}
					aria-label={t("agentMembers.label")}
					aria-busy={agents.isPending || undefined}
				>
					{!list ? (
						<li className={styles.agent}>
							<Skeleton width="40%" height={20} />
						</li>
					) : (
						list.map((agent) => {
							const expanded = open === agent.id;
							const panelId = `agent-panel-${agent.id}`;
							return (
								<li key={agent.id} className={styles.agent}>
									<div className={styles.agentHead}>
										<div className={styles.agentMain}>
											<Avatar
												name={agent.name}
												size="md"
												decorative
												agent
												color={agent.avatarColor}
											/>
											<span className={styles.tokenName}>{agent.name}</span>
											{agent.disabled ? (
												<span className={styles.badge} data-tone="warn">
													{t("agentMembers.disabled")}
												</span>
											) : null}
											<span className={styles.badge}>
												{t("agentMembers.tokensCount", { n: agent.tokens })}
											</span>
											{agent.webhook ? (
												<span
													className={styles.badge}
													data-tone={agent.webhook.paused ? "warn" : undefined}
												>
													{agent.webhook.paused
														? t("agentMembers.webhookPaused")
														: t("agentMembers.webhookSet")}
												</span>
											) : null}
										</div>
										<Button
											size="sm"
											aria-expanded={expanded}
											aria-controls={panelId}
											aria-label={t("agentMembers.manageOf", {
												name: agent.name,
											})}
											onClick={() => setOpen(expanded ? null : agent.id)}
										>
											{t("agentMembers.manage")}
										</Button>
										<Button
											size="sm"
											variant="ghost"
											aria-label={t("agentMembers.editOf", {
												name: agent.name,
											})}
											onClick={() => setEditing(agent)}
										>
											{t("agentMembers.edit")}
										</Button>
										{agent.disabled ? (
											<Button
												size="sm"
												variant="ghost"
												aria-label={t("agentMembers.enableOf", {
													name: agent.name,
												})}
												onClick={() => void toggle(agent, false)}
											>
												{t("agentMembers.enable")}
											</Button>
										) : (
											<Button
												size="sm"
												variant="ghost"
												aria-label={t("agentMembers.disableOf", {
													name: agent.name,
												})}
												onClick={(e) =>
													disabling.openFor(agent)({
														triggerRef: { current: e.currentTarget },
													})
												}
											>
												{t("agentMembers.disable")}
											</Button>
										)}
									</div>
									{expanded ? (
										<div id={panelId} className={styles.panel}>
											<AgentTokens workspaceId={ws} agent={agent} />
											<section>
												<h3 className={styles.panelTitle}>
													{t("agentMembers.connections.title")}
												</h3>
												<p className={styles.note}>
													{t("agentMembers.connections.description")}
												</p>
												<TestConnection workspaceId={ws} agentId={agent.id} />
											</section>
											<section>
												<h3 className={styles.panelTitle}>
													{t("webhook.title")}
												</h3>
												<p className={styles.note}>
													{t("webhook.description")}
												</p>
												<AgentWebhook
													key={agent.id}
													workspaceId={ws}
													agent={agent}
												/>
											</section>
										</div>
									) : null}
								</li>
							);
						})
					)}
				</ul>
			)}
			<AgentDialog
				open={creating}
				onOpenChange={setCreating}
				workspaceId={ws}
				projects={projects.data ?? []}
				onCreated={(agent) => {
					setOpen(agent.id);
					toast.show({
						title: t("agentMembers.createdDone", { name: agent.name }),
						tone: "success",
					});
				}}
			/>
			<AgentDialog
				open={editing !== null}
				onOpenChange={(o) => {
					if (!o) setEditing(null);
				}}
				workspaceId={ws}
				projects={[]}
				agent={editing ?? undefined}
			/>
			<ConfirmDialog
				{...disabling.dialogProps}
				title={t("agentMembers.disableTitle", {
					name: disabling.item?.name ?? "",
				})}
				description={t("agentMembers.disableHelp")}
				confirmLabel={t("agentMembers.disable")}
				pending={setDisabled.isPending}
				error={dialogError}
				onConfirm={confirmDisable}
			/>
		</section>
	);
}
