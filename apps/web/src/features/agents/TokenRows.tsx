import type { TokenDTO } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { formatDate } from "../common/dates";
import { Skeleton } from "../common/Skeleton";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import styles from "./Agents.module.css";
import { tokenLabel } from "./connect";

/**
 * The rows of a token list and the confirmation to revoke one: shared by a person's own tokens and
 * an agent's, so both clear a stale error when the dialog opens and close the same way.
 * `live` undefined means "still loading". `revoke` rejects when the server refuses.
 */
export function TokenRows({
	live,
	pending,
	label,
	revoke,
	revoking,
}: {
	live: TokenDTO[] | undefined;
	pending: boolean;
	label: string;
	revoke(id: string): Promise<unknown>;
	revoking: boolean;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const confirm = useTargetDialog<TokenDTO>();
	const [dialogError, setDialogError] = useState<string | null>(null);
	const now = Date.now();

	async function doRevoke() {
		const token = confirm.item;
		if (!token) return;
		setDialogError(null);
		try {
			await revoke(token.id);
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
		<>
			<ul
				className={styles.tokens}
				aria-busy={pending || undefined}
				aria-label={label}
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
									{token.clientName && personal ? ` · ${token.clientName}` : ""}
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
			<ConfirmDialog
				{...confirm.dialogProps}
				onOpenChange={(open) => {
					setDialogError(null);
					confirm.dialogProps.onOpenChange(open);
				}}
				title={t("agents.revokeTitle", { name: confirm.item?.name ?? "" })}
				description={t("agents.revokeHelp")}
				confirmLabel={t("agents.revoke")}
				pending={revoking}
				error={dialogError}
				onConfirm={doRevoke}
			/>
		</>
	);
}
