import type { UnattributedAgentTokenDTO } from "@ocicat/shared";
import { type MouseEvent, useState } from "react";
import {
	useRevokeUnattributedToken,
	useUnattributedAgentTokens,
} from "../../api/agents";
import { useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { formatDate } from "../common/dates";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import styles from "./Agents.module.css";
import { tokenLabel } from "./connect";

/**
 * The live agent tokens made before Ocicat recorded who made them (1.0.0): disabling their
 * creator cannot revoke them, so the admin decides. Nothing is revoked without asking; the
 * notice goes away when none are left.
 */
export function UnattributedTokens({ workspaceId }: { workspaceId: string }) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const tokens = useUnattributedAgentTokens(workspaceId);
	const revoke = useRevokeUnattributedToken(workspaceId);
	const one = useTargetDialog<UnattributedAgentTokenDTO>();
	const all = useTargetDialog<UnattributedAgentTokenDTO[]>();
	const [dialogError, setDialogError] = useState<string | null>(null);
	const list = tokens.data;
	if (!list || list.length === 0) return null;
	const titleId = `unattributed-tokens-${workspaceId}`;

	async function revokeOne() {
		const token = one.item;
		if (!token) return;
		setDialogError(null);
		try {
			await revoke.mutateAsync(token);
			toast.show({
				title: t("agents.revoked", { name: token.name }),
				tone: "success",
			});
			one.finish();
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	async function revokeAll() {
		const chosen = all.item ?? [];
		setDialogError(null);
		let failed = false;
		for (const token of chosen) {
			try {
				await revoke.mutateAsync(token);
			} catch {
				failed = true;
			}
		}
		if (failed) {
			setDialogError(t("agentMembers.unattributed.partial"));
			return;
		}
		toast.show({
			title: t("agentMembers.unattributed.revokedAll"),
			tone: "success",
		});
		all.finish();
	}

	const opening =
		<T,>(dialog: ReturnType<typeof useTargetDialog<T>>, item: T) =>
		(e: MouseEvent<HTMLButtonElement>) => {
			setDialogError(null);
			dialog.openFor(item)({ triggerRef: { current: e.currentTarget } });
		};
	const keepError = (dialog: { onOpenChange(open: boolean): void }) => ({
		onOpenChange: (open: boolean) => {
			setDialogError(null);
			dialog.onOpenChange(open);
		},
	});

	return (
		<section className={styles.unattributed} aria-labelledby={titleId}>
			<h2 id={titleId} className={styles.panelTitle}>
				{t("agentMembers.unattributed.title")}
			</h2>
			<p className={styles.note}>
				{list.length === 1
					? t("agentMembers.unattributed.body.one")
					: t("agentMembers.unattributed.body", { count: list.length })}
			</p>
			<ul className={styles.tokens}>
				{list.map((token) => (
					<li key={token.id} className={styles.token}>
						<div className={styles.tokenMain}>
							<span className={styles.tokenName}>{token.name}</span>
							<code className={styles.prefix}>{tokenLabel(token)}</code>
						</div>
						<p className={styles.meta}>
							{t("agentMembers.unattributed.meta", {
								agent: token.agentName,
								date: formatDate(token.createdAt, locale),
							})}
							{" · "}
							{token.lastUsedAt === null
								? t("agents.tokens.neverUsed")
								: t("agents.tokens.lastUsed", {
										date: formatDate(token.lastUsedAt, locale),
									})}
						</p>
						<Button
							size="sm"
							variant="ghost"
							aria-label={t("agents.revokeOf", { name: token.name })}
							onClick={opening(one, token)}
						>
							{t("agents.revoke")}
						</Button>
					</li>
				))}
			</ul>
			<div>
				<Button size="sm" onClick={opening(all, list)}>
					{t("agentMembers.unattributed.revokeAll")}
				</Button>
			</div>
			<ConfirmDialog
				{...one.dialogProps}
				{...keepError(one.dialogProps)}
				title={t("agents.revokeTitle", { name: one.item?.name ?? "" })}
				description={t("agents.revokeHelp")}
				confirmLabel={t("agents.revoke")}
				pending={revoke.isPending}
				error={dialogError}
				onConfirm={revokeOne}
			/>
			<ConfirmDialog
				{...all.dialogProps}
				{...keepError(all.dialogProps)}
				title={
					all.item?.length === 1
						? t("agentMembers.unattributed.revokeAllTitle.one")
						: t("agentMembers.unattributed.revokeAllTitle", {
								count: all.item?.length ?? 0,
							})
				}
				description={t("agentMembers.unattributed.revokeAllHelp")}
				confirmLabel={t("agentMembers.unattributed.revokeAllConfirm")}
				pending={revoke.isPending}
				error={dialogError}
				onConfirm={revokeAll}
			/>
		</section>
	);
}
