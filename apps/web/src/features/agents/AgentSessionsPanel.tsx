import {
	type AgentSessionDTO,
	UNDO_SESSION_MAX,
} from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useMembers } from "../../api/queries";
import {
	type UndoReason,
	type UndoSessionResult,
	useAgentSessions,
	useUndoSession,
} from "../../api/undo";
import { type MessageKey, useLocale, useT } from "../../i18n";
import { Button } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { formatDate } from "../common/dates";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import styles from "./Agents.module.css";

const REASONS: readonly UndoReason[] = [
	"changed_since",
	"not_undoable",
	"forbidden",
];

/** "Se deshicieron 2 cambios. 1 no se pudo: alguien la cambió después." */
function useSummary() {
	const t = useT();
	return (result: UndoSessionResult): string => {
		const done =
			result.undone === 0
				? t("sessions.result.none")
				: result.undone === 1
					? t("sessions.result.done.one")
					: t("sessions.result.done", { count: result.undone });
		const skipped = REASONS.flatMap((reason) => {
			const count = result.skipped.filter((s) => s.reason === reason).length;
			if (count === 0) return [];
			return [
				t(
					count === 1
						? "sessions.result.skipped"
						: "sessions.result.skipped.many",
					{
						count,
						reason: t(`sessions.reason.${reason}` as MessageKey),
					},
				),
			];
		});
		return [done, ...skipped].join(" ");
	};
}

/**
 * Settings → Agents & MCP: the recent sessions of agents (what they changed, with which client and
 * token) and "Deshacer toda la sesión", which asks first with the number of changes and then says
 * what it undid and what it could not. A person sees their own sessions, an admin everybody's.
 */
export function AgentSessionsPanel({ workspaceId }: { workspaceId: string }) {
	const t = useT();
	const { locale } = useLocale();
	const { me } = useShell();
	const sessions = useAgentSessions(workspaceId);
	const members = useMembers(workspaceId);
	const undo = useUndoSession(workspaceId);
	const confirm = useTargetDialog<AgentSessionDTO>();
	const [dialogError, setDialogError] = useState<string | null>(null);
	const [result, setResult] = useState<string | null>(null);
	const summary = useSummary();
	const names = new Map(
		(members.data ?? []).map((m) => [m.user.id, m.user.name]),
	);
	const stamp = (ms: number) =>
		`${formatDate(ms, locale)}, ${new Intl.DateTimeFormat(locale, {
			hour: "2-digit",
			minute: "2-digit",
		}).format(new Date(ms))}`;
	const clientOf = (s: AgentSessionDTO) =>
		s.clientName ?? t("sessions.unknownClient");

	async function doUndo() {
		const target = confirm.item;
		if (!target) return;
		setDialogError(null);
		try {
			setResult(summary(await undo.mutateAsync(target.id)));
		} catch (error) {
			setDialogError(describeError(error).form ?? t("errors.generic"));
			return;
		}
		confirm.finish();
	}

	const list = sessions.data;
	const pending = confirm.item?.pending ?? 0;
	return (
		<section aria-label={t("sessions.title")} className={styles.panelBody}>
			<div role="status">{result}</div>
			{sessions.isError && !list ? (
				<ErrorState
					message={t("sessions.error")}
					onRetry={() => void sessions.refetch()}
				/>
			) : !list ? (
				<Skeleton width="60%" height={20} />
			) : list.length === 0 ? (
				<p className={styles.note}>{t("sessions.empty")}</p>
			) : (
				<ul className={styles.sessions} aria-label={t("sessions.list")}>
					{list.map((s) => (
						<li key={s.id} className={styles.session}>
							<div className={styles.tokenMain}>
								<strong>{clientOf(s)}</strong>
								{s.tokenName ? (
									<span className={styles.badge}>
										{t("sessions.token", { token: s.tokenName })}
									</span>
								) : null}
								<span className={styles.badge}>
									{s.changes === 1
										? t("sessions.changes.one")
										: t("sessions.changes", { count: s.changes })}
								</span>
								{s.undoneAt !== null ? (
									<span className={styles.badge}>{t("sessions.undone")}</span>
								) : null}
							</div>
							<span className={styles.meta}>
								{s.userId !== me.user.id && names.get(s.userId)
									? `${t("sessions.by", { name: names.get(s.userId) ?? "" })} · `
									: ""}
								{t("sessions.when", {
									start: stamp(s.startedAt),
									last: stamp(s.lastSeenAt),
								})}
							</span>
							{s.undoneAt === null && s.pending > UNDO_SESSION_MAX ? (
								<p className={styles.note}>
									{t("sessions.tooLong", { max: UNDO_SESSION_MAX })}
								</p>
							) : null}
							{s.undoneAt === null ? (
								<Button
									size="sm"
									disabled={s.pending > UNDO_SESSION_MAX}
									aria-label={t("sessions.undoOf", { client: clientOf(s) })}
									onClick={(e) => {
										setDialogError(null);
										confirm.openFor(s)({
											triggerRef: { current: e.currentTarget },
										});
									}}
								>
									{t("sessions.undo")}
								</Button>
							) : null}
						</li>
					))}
				</ul>
			)}
			<ConfirmDialog
				{...confirm.dialogProps}
				title={t("sessions.confirm.title")}
				description={
					pending === 1
						? t("sessions.confirm.description.one", {
								client: confirm.item ? clientOf(confirm.item) : "",
							})
						: t("sessions.confirm.description", {
								count: pending,
								client: confirm.item ? clientOf(confirm.item) : "",
							})
				}
				confirmLabel={t("sessions.undo")}
				pending={undo.isPending}
				error={dialogError}
				onConfirm={() => void doUndo()}
			/>
		</section>
	);
}
