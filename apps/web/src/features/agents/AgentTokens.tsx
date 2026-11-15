import type {
	AgentDTO,
	CreatedTokenDTO,
	TokenDTO,
} from "@cactusdeck/pulso-shared";
import { useRef, useState } from "react";
import { useAgentTokens, useRevokeAgentToken } from "../../api/agents";
import { useProjects } from "../../api/projects";
import { useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { formatDate } from "../common/dates";
import { EmptyState, ErrorState } from "../common/states";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import styles from "./Agents.module.css";
import { CodeBlock } from "./CodeBlock";
import { CreateTokenDialog } from "./CreateTokenDialog";
import { tokenLabel } from "./connect";

/** The agent's tokens: make one (secret shown once), see when it was used, revoke it. */
export function AgentTokens({
	workspaceId,
	agent,
}: {
	workspaceId: string;
	agent: AgentDTO;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const tokens = useAgentTokens(workspaceId, agent.id);
	const revoke = useRevokeAgentToken(workspaceId, agent.id);
	const projects = useProjects(workspaceId);
	const confirm = useTargetDialog<TokenDTO>();
	const [creating, setCreating] = useState(false);
	const copyRef = useRef<HTMLButtonElement>(null);
	const [fresh, setFresh] = useState<CreatedTokenDTO | null>(null);
	const [dialogError, setDialogError] = useState<string | null>(null);
	const live = tokens.data?.filter((x) => x.revokedAt === null);
	const now = Date.now();

	async function doRevoke() {
		const token = confirm.item;
		if (!token) return;
		setDialogError(null);
		try {
			await revoke.mutateAsync(token.id);
			toast.show({
				title: t("agents.revoked", { name: token.name }),
				tone: "success",
			});
			confirm.finish();
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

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
				<ul
					className={styles.tokens}
					aria-busy={tokens.isPending || undefined}
					aria-label={t("agentMembers.tokens.label", { name: agent.name })}
				>
					{(live ?? []).map((token) => {
						const expired = token.expiresAt !== null && token.expiresAt <= now;
						return (
							<li key={token.id} className={styles.token}>
								<div className={styles.tokenMain}>
									<span className={styles.tokenName}>{token.name}</span>
									<code className={styles.prefix}>{tokenLabel(token)}</code>
									<span className={styles.badge}>
										{token.scope === "write"
											? t("agents.scope.writeShort")
											: t("agents.scope.readShort")}
									</span>
									{expired ? (
										<span className={styles.badge} data-tone="warn">
											{t("agents.tokens.expired")}
										</span>
									) : null}
								</div>
								<p className={styles.meta}>
									{token.lastUsedAt === null
										? t("agents.tokens.neverUsed")
										: t("agents.tokens.lastUsed", {
												date: formatDate(token.lastUsedAt, locale),
											})}
									{token.expiresAt !== null && !expired
										? ` · ${t("agents.tokens.expires", { date: formatDate(token.expiresAt, locale) })}`
										: ""}
									{token.projectIds
										? ` · ${t("agents.tokens.projects", { n: token.projectIds.length })}`
										: ""}
								</p>
								<Button
									size="sm"
									variant="ghost"
									aria-label={t("agents.revokeOf", { name: token.name })}
									onClick={(e) =>
										confirm.openFor(token)({
											triggerRef: { current: e.currentTarget },
										})
									}
								>
									{t("agents.revoke")}
								</Button>
							</li>
						);
					})}
				</ul>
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
			<ConfirmDialog
				{...confirm.dialogProps}
				title={t("agents.revokeTitle", { name: confirm.item?.name ?? "" })}
				description={t("agents.revokeHelp")}
				confirmLabel={t("agents.revoke")}
				pending={revoke.isPending}
				error={dialogError}
				onConfirm={doRevoke}
			/>
		</section>
	);
}
