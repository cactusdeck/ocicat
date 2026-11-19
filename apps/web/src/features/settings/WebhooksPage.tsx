import {
	type ProjectDTO,
	WEBHOOKS_PER_WORKSPACE,
	type WebhookDTO,
} from "@cactusdeck/pulso-shared";
import { useEffect, useId, useRef, useState } from "react";
import { useProjects } from "../../api/projects";
import {
	useDeleteWebhook,
	useSendWebhookNow,
	useUpdateWebhook,
	useWebhooks,
} from "../../api/webhooks";
import { type MessageKey, useLocale, useT } from "../../i18n";
import {
	Button,
	Menu,
	type MenuItem,
	type MenuSelectContext,
	useToast,
} from "../../ui";
import { MoreIcon } from "../../ui/icons";
import { formatAbsolute } from "../activity/time";
import { CodeBlock } from "../agents/CodeBlock";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { Notice } from "../common/Notice";
import { SectionHeader } from "../common/SectionHeader";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { type TargetDialog, useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import styles from "./Integrations.module.css";
import { DeliveryResult, WebhookDeliveries } from "./WebhookDeliveries";
import { EVENT_LABELS, WebhookDialog } from "./WebhookDialog";
import { SIGNATURE_EXAMPLE } from "./webhookSignature";

/** A secret just made (on creation or rotation): on screen until the admin says it is copied. */
interface FreshSecret {
	webhookId: string;
	url: string;
	secret: string;
}

/**
 * Settings → Integraciones → Webhooks (workspace admins): the workspace's webhooks with
 * their state, "Probar", the history of deliveries, pause and resume, a new secret,
 * and how to check a signature.
 */
export default function WebhooksPage() {
	const t = useT();
	const toast = useToast();
	const { workspace, me } = useShell();
	const ws = workspace?.id ?? "";
	const hooks = useWebhooks(workspace?.id);
	const projects = useProjects(workspace?.id);
	const update = useUpdateWebhook(ws);
	const remove = useDeleteWebhook(ws);
	const deleting = useTargetDialog<WebhookDTO>();
	const rotating = useTargetDialog<WebhookDTO>();
	const [dialogError, setDialogError] = useState<string | null>(null);
	// `hook` outlives `open` so the closing dialog keeps its words and knows where focus goes.
	const [form, setForm] = useState<{ open: boolean; hook: WebhookDTO | null }>({
		open: false,
		hook: null,
	});
	const editFocus = useRef<HTMLElement | null>(null);
	// The secret lives only here, until the admin says they copied it: never in the query cache.
	const [fresh, setFresh] = useState<FreshSecret | null>(null);
	const [rotated, setRotated] = useState(false);
	const copyRef = useRef<HTMLButtonElement>(null);
	const freshTitle = useId();
	const verifyTitle = useId();
	useDocumentTitle(t("integrations.webhooks"), workspace?.name);
	useEffect(() => {
		if (!deleting.open && !rotating.open) setDialogError(null);
	}, [deleting.open, rotating.open]);
	if (!workspace) return null;
	const canMark = me.user.isInstanceAdmin;
	const list = hooks.data;
	const full = (list?.length ?? 0) >= WEBHOOKS_PER_WORKSPACE;

	async function setActive(hook: WebhookDTO, active: boolean) {
		try {
			await update.mutateAsync({ id: hook.id, active });
			toast.show({
				title: t(active ? "webhooks.resumed" : "webhooks.paused"),
				tone: "success",
			});
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
		}
	}

	async function confirmRotate() {
		const hook = rotating.item;
		if (!hook) return;
		setDialogError(null);
		try {
			const result = await update.mutateAsync({
				id: hook.id,
				rotateSecret: true,
			});
			// The answer holds the new secret: shown below, forgotten by the mutation now.
			update.reset();
			if (result.secret)
				setFresh({ webhookId: hook.id, url: hook.url, secret: result.secret });
			setRotated(true);
			toast.show({ title: t("webhooks.rotated"), tone: "success" });
			rotating.close();
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	async function confirmDelete() {
		const hook = deleting.item;
		if (!hook) return;
		setDialogError(null);
		try {
			await remove.mutateAsync(hook.id);
			if (fresh?.webhookId === hook.id) setFresh(null);
			toast.show({ title: t("webhooks.deleted"), tone: "success" });
			deleting.finish();
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	const openRotate = (hook: WebhookDTO) => (context: MenuSelectContext) => {
		setRotated(false);
		rotating.openFor(hook)(context);
	};
	const openEdit = (hook: WebhookDTO) => (context: MenuSelectContext) => {
		editFocus.current = context.triggerRef.current;
		setForm({ open: true, hook });
	};

	return (
		<div className={styles.page}>
			<section className={styles.page}>
				<SectionHeader
					title={t("webhooks.title")}
					description={t("webhooks.description")}
					actions={
						<Button
							variant="primary"
							disabled={full}
							onClick={() => setForm({ open: true, hook: null })}
						>
							{t("webhooks.add")}
						</Button>
					}
				/>
				{full ? (
					<Notice>
						{t("webhooks.limit", { max: WEBHOOKS_PER_WORKSPACE })}
					</Notice>
				) : null}
				{fresh ? (
					<div
						className={styles.fresh}
						role="status"
						aria-labelledby={freshTitle}
					>
						<p id={freshTitle} className={styles.freshTitle}>
							{t("webhooks.secret.title")}
						</p>
						<p>{t("webhooks.secret.for", { url: fresh.url })}</p>
						<p>{t("webhooks.secret.help")}</p>
						<CodeBlock
							text={fresh.secret}
							copyLabel={t("webhooks.secret.copy")}
							copyRef={copyRef}
						/>
						<div>
							<Button onClick={() => setFresh(null)}>
								{t("webhooks.secret.dismiss")}
							</Button>
						</div>
					</div>
				) : null}
				{hooks.isError ? (
					<ErrorState
						message={t("webhooks.loadError")}
						onRetry={() => hooks.refetch()}
					/>
				) : !list ? (
					<Skeleton width="60%" height={20} />
				) : list.length === 0 ? (
					<EmptyState
						title={t("webhooks.empty.title")}
						description={t("webhooks.empty.description")}
					/>
				) : (
					<ul aria-label={t("webhooks.list")} className={styles.list}>
						{list.map((hook) => (
							<WebhookRow
								key={hook.id}
								hook={hook}
								workspaceId={workspace.id}
								projects={projects.data ?? []}
								onPause={(active) => void setActive(hook, active)}
								onEdit={openEdit(hook)}
								onRotate={openRotate(hook)}
								onDelete={deleting.openFor(hook)}
							/>
						))}
					</ul>
				)}
			</section>
			<section aria-labelledby={verifyTitle} className={styles.verify}>
				<h3 id={verifyTitle} className={styles.historyTitle}>
					{t("webhooks.verify.title")}
				</h3>
				<p>{t("webhooks.verify.help")}</p>
				<p>{t("webhooks.verify.headers")}</p>
				<CodeBlock
					text={SIGNATURE_EXAMPLE}
					copyLabel={t("webhooks.verify.copy")}
				/>
			</section>
			<WebhookDialog
				open={form.open}
				onOpenChange={(open) => setForm((f) => ({ ...f, open }))}
				workspaceId={workspace.id}
				projects={projects.data ?? []}
				hook={form.hook ?? undefined}
				canMark={canMark}
				returnFocusTo={form.hook ? editFocus : copyRef}
				onCreated={(made) => {
					setFresh({
						webhookId: made.webhook.id,
						url: made.webhook.url,
						secret: made.secret,
					});
					toast.show({ title: t("webhooks.created"), tone: "success" });
				}}
				onSaved={() =>
					toast.show({ title: t("webhooks.saved"), tone: "success" })
				}
			/>
			<ConfirmDialog
				{...rotating.dialogProps}
				returnFocusTo={rotated ? copyRef : rotating.dialogProps.returnFocusTo}
				title={t("webhooks.rotateTitle")}
				description={t("webhooks.rotateHelp")}
				confirmLabel={t("webhooks.rotate")}
				pending={update.isPending}
				error={dialogError}
				onConfirm={confirmRotate}
			/>
			<ConfirmDialog
				{...deleting.dialogProps}
				title={t("webhooks.deleteTitle")}
				description={t("webhooks.deleteHelp", {
					url: deleting.item?.url ?? "",
				})}
				confirmLabel={t("webhooks.delete")}
				pending={remove.isPending}
				error={dialogError}
				onConfirm={confirmDelete}
			/>
		</div>
	);
}

/** The badge's words and tone for where a webhook stands. */
function stateOf(hook: WebhookDTO): {
	label: MessageKey;
	tone: "ok" | "danger" | undefined;
} {
	if (!hook.active) return { label: "webhooks.state.paused", tone: undefined };
	if (hook.pausedReason === "failures")
		return { label: "webhooks.state.failures", tone: "danger" };
	if (hook.pausedReason === "secret")
		return { label: "webhooks.state.secret", tone: "danger" };
	return { label: "webhooks.state.active", tone: "ok" };
}

function WebhookRow({
	hook,
	workspaceId,
	projects,
	onPause,
	onEdit,
	onRotate,
	onDelete,
}: {
	hook: WebhookDTO;
	workspaceId: string;
	projects: ProjectDTO[];
	/** `false` pauses, `true` resumes (also a pause Pulso made after failures). */
	onPause(active: boolean): void;
	onEdit(context: MenuSelectContext): void;
	onRotate(context: MenuSelectContext): void;
	onDelete: ReturnType<TargetDialog<WebhookDTO>["openFor"]>;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const historyId = useId();
	const send = useSendWebhookNow(workspaceId, hook.id);
	const [result, setResult] =
		useState<Parameters<typeof DeliveryResult>[0]["delivery"]>();
	const [history, setHistory] = useState(false);
	const state = stateOf(hook);
	// Pulso's own pause for failures ends with "Reanudar"; an unreadable secret, only with a new one.
	const resumable = !hook.active || hook.pausedReason === "failures";

	async function ping() {
		setResult(undefined);
		try {
			setResult(await send.mutateAsync({ ping: true }));
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
		}
	}

	const date = hook.lastAt === null ? "" : formatAbsolute(hook.lastAt, locale);
	const last =
		hook.lastStatus === null
			? t("webhooks.last.none")
			: hook.lastStatus === 0
				? t("webhooks.last.noAnswer", { date })
				: hook.lastStatus >= 200 && hook.lastStatus < 300
					? t("webhooks.last.ok", { status: hook.lastStatus, date })
					: t("webhooks.last.error", { status: hook.lastStatus, date });
	const names = (hook.projectIds ?? []).flatMap((id) => {
		const p = projects.find((x) => x.id === id);
		return p ? [p.name] : [];
	});
	const items: MenuItem[] = [
		{ id: "edit", label: t("webhooks.edit"), onSelect: onEdit },
		...(resumable
			? [
					{
						id: "resume",
						label: t("webhooks.resume"),
						onSelect: () => onPause(true),
					},
				]
			: hook.pausedReason === "secret"
				? []
				: [
						{
							id: "pause",
							label: t("webhooks.pause"),
							onSelect: () => onPause(false),
						},
					]),
		{ id: "rotate", label: t("webhooks.rotate"), onSelect: onRotate },
		{ separator: true },
		{
			id: "delete",
			label: t("webhooks.delete"),
			tone: "danger",
			onSelect: onDelete,
		},
	];

	return (
		<li className={styles.item}>
			<div className={styles.head}>
				<h3 className={styles.url}>{hook.url}</h3>
				<span className={styles.badge} data-tone={state.tone}>
					{t(state.label)}
				</span>
				{hook.allowPrivate ? (
					<span className={styles.badge}>{t("webhooks.local")}</span>
				) : null}
			</div>
			<p className={styles.meta}>
				<span>
					{t("webhooks.eventsOf", {
						names: hook.events.map((e) => t(EVENT_LABELS[e].label)).join(", "),
					})}
				</span>
				<span>
					{hook.projectIds === null
						? t("webhooks.projectsAll")
						: t("webhooks.projectsOf", { names: names.join(", ") || "—" })}
				</span>
				<span>{last}</span>
			</p>
			{!hook.active ? <Notice>{t("webhooks.pausedByAdmin")}</Notice> : null}
			{hook.pausedReason === "failures" ? (
				<div className={styles.actions}>
					<Notice>{t("webhooks.pausedFailures")}</Notice>
					<Button size="sm" onClick={() => onPause(true)}>
						{t("webhooks.resume")}
					</Button>
				</div>
			) : null}
			{hook.pausedReason === "secret" ? (
				<div className={styles.actions}>
					<Notice>{t("webhooks.pausedSecret")}</Notice>
					<Button
						size="sm"
						onClick={(e) =>
							onRotate({ triggerRef: { current: e.currentTarget } })
						}
					>
						{t("webhooks.rotate")}
					</Button>
				</div>
			) : null}
			<div className={styles.actions}>
				<Button
					size="sm"
					aria-label={t("webhooks.testOf", { url: hook.url })}
					loading={send.isPending}
					onClick={() => void ping()}
				>
					{t("webhooks.test")}
				</Button>
				<Button
					size="sm"
					variant="ghost"
					aria-label={t("webhooks.historyOf", { url: hook.url })}
					aria-expanded={history}
					aria-controls={historyId}
					onClick={() => setHistory((v) => !v)}
				>
					{t("webhooks.history")}
				</Button>
				<Menu
					align="end"
					trigger={
						<Button
							size="sm"
							variant="ghost"
							aria-label={t("webhooks.actionsOf", { url: hook.url })}
						>
							<MoreIcon />
						</Button>
					}
					items={items}
				/>
			</div>
			<div aria-live="polite">
				{result ? <DeliveryResult delivery={result} /> : null}
			</div>
			<div id={historyId} hidden={!history}>
				{history ? (
					<WebhookDeliveries workspaceId={workspaceId} webhookId={hook.id} />
				) : null}
			</div>
		</li>
	);
}
