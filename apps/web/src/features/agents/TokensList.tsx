import type { TokenDTO } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useRevokeToken, useTokens } from "../../api/tokens";
import { useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { formatDate } from "../common/dates";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import styles from "./Agents.module.css";
import { tokenLabel } from "./connect";

/** The person's live tokens: when each was last used and by which client, and "Revocar". */
export function TokensList({ workspaceId }: { workspaceId: string }) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const tokens = useTokens(workspaceId);
	const revoke = useRevokeToken(workspaceId);
	const confirm = useTargetDialog<TokenDTO>();
	const [dialogError, setDialogError] = useState<string | null>(null);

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
			// The list reloads by itself (onSettled): a token already gone disappears from it.
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	// A revoked token is gone for good: the list only has what still works (or just expired).
	const live = tokens.data?.filter((token) => token.revokedAt === null);
	const now = Date.now();

	return (
		<>
			{tokens.isError ? (
				<ErrorState
					message={t("agents.tokens.loadError")}
					onRetry={() => tokens.refetch()}
				/>
			) : live && live.length === 0 ? (
				<EmptyState
					title={t("agents.tokens.empty.title")}
					description={t("agents.tokens.empty.description")}
				/>
			) : (
				<ul
					className={styles.tokens}
					aria-busy={tokens.isPending || undefined}
					aria-label={t("agents.tokens.label")}
				>
					{!live ? (
						<li className={styles.token}>
							<Skeleton width="40%" height={20} />
						</li>
					) : (
						live.map((token) => {
							// An authorization's `expiresAt` is only the current access token: it renews itself.
							const personal = token.kind === "pat";
							const expired =
								personal && token.expiresAt !== null && token.expiresAt <= now;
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
										{token.clientName && personal
											? ` · ${token.clientName}`
											: ""}
										{personal && token.expiresAt !== null && !expired
											? ` · ${t("agents.tokens.expires", {
													date: formatDate(token.expiresAt, locale),
												})}`
											: ""}
										{token.projectIds
											? ` · ${t("agents.tokens.projects", { n: token.projectIds.length })}`
											: ""}
									</p>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("agents.revokeOf", { name: token.name })}
										onClick={(e) => {
											setDialogError(null);
											confirm.openFor(token)({
												triggerRef: { current: e.currentTarget },
											});
										}}
									>
										{t("agents.revoke")}
									</Button>
								</li>
							);
						})
					)}
				</ul>
			)}
			<ConfirmDialog
				{...confirm.dialogProps}
				title={t("agents.revokeTitle", { name: confirm.item?.name ?? "" })}
				description={t("agents.revokeHelp")}
				confirmLabel={t("agents.revoke")}
				pending={revoke.isPending}
				error={dialogError}
				onConfirm={doRevoke}
			/>
		</>
	);
}
