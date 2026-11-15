import type { AgentDTO, CreatedTokenDTO } from "@cactusdeck/pulso-shared";
import { useRef, useState } from "react";
import { useAgentTokens, useRevokeAgentToken } from "../../api/agents";
import { useProjects } from "../../api/projects";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { EmptyState, ErrorState } from "../common/states";
import styles from "./Agents.module.css";
import { CodeBlock } from "./CodeBlock";
import { CreateTokenDialog } from "./CreateTokenDialog";
import { TokenRows } from "./TokenRows";

/** The agent's tokens: make one (secret shown once), see when it was used, revoke it. */
export function AgentTokens({
	workspaceId,
	agent,
}: {
	workspaceId: string;
	agent: AgentDTO;
}) {
	const t = useT();
	const tokens = useAgentTokens(workspaceId, agent.id);
	const revoke = useRevokeAgentToken(workspaceId, agent.id);
	const projects = useProjects(workspaceId);
	const [creating, setCreating] = useState(false);
	const copyRef = useRef<HTMLButtonElement>(null);
	const [fresh, setFresh] = useState<CreatedTokenDTO | null>(null);
	const live = tokens.data?.filter((x) => x.revokedAt === null);

	return (
		<section
			className={styles.connect}
			aria-label={t("agentMembers.tokens.label", { name: agent.name })}
		>
			<div className={styles.actions}>
				<h3 className={styles.panelTitle}>{t("agentMembers.tokens.title")}</h3>
				<Button
					variant="primary"
					size="sm"
					disabled={agent.disabled}
					onClick={() => setCreating(true)}
				>
					{t("agents.create.open")}
				</Button>
			</div>
			<p className={styles.note}>
				{agent.disabled
					? t("agentMembers.tokens.disabledNote")
					: t("agentMembers.tokens.description")}
			</p>
			{fresh ? (
				<div className={styles.fresh} role="status">
					<p className={styles.freshTitle}>
						{t("agents.fresh.title", { name: fresh.name })}
					</p>
					<p className={styles.note}>{t("agents.fresh.help")}</p>
					<CodeBlock
						text={fresh.token}
						copyLabel={t("agents.fresh.copy")}
						copyRef={copyRef}
					/>
					<div>
						<Button onClick={() => setFresh(null)}>
							{t("agents.fresh.dismiss")}
						</Button>
					</div>
				</div>
			) : null}
			{tokens.isError ? (
				<ErrorState
					message={t("agentMembers.tokens.loadError")}
					onRetry={() => tokens.refetch()}
				/>
			) : live && live.length === 0 ? (
				<EmptyState title={t("agentMembers.tokens.empty")} />
			) : (
				<TokenRows
					live={live}
					pending={tokens.isPending}
					label={t("agentMembers.tokens.label", { name: agent.name })}
					revoke={(id) => revoke.mutateAsync(id)}
					revoking={revoke.isPending}
				/>
			)}
			<CreateTokenDialog
				open={creating}
				onOpenChange={setCreating}
				workspaceId={workspaceId}
				projects={projects.data ?? []}
				onCreated={setFresh}
				returnFocusTo={copyRef}
				agentId={agent.id}
			/>
		</section>
	);
}
