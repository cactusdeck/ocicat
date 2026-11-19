import {
	GITHUB_INTEGRATIONS_PER_WORKSPACE,
	type GithubIntegrationDTO,
	type UpdateGithubIntegrationInput,
} from "@cactusdeck/pulso-shared";
import {
	type FormEvent,
	type RefObject,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import {
	useConnectGithub,
	useDisconnectGithub,
	useGithubIntegrations,
	useRotateGithubSecret,
	useUpdateGithubIntegration,
} from "../../api/integrations";
import { useLocale, useT } from "../../i18n";
import {
	Button,
	Dialog,
	Field,
	Input,
	Menu,
	type MenuItem,
	type MenuSelectContext,
	useToast,
} from "../../ui";
import { MoreIcon } from "../../ui/icons";
import { formatAbsolute } from "../activity/time";
import { CodeBlock } from "../agents/CodeBlock";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { FormError } from "../common/FormError";
import { Notice } from "../common/Notice";
import { SectionHeader } from "../common/SectionHeader";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { type TargetDialog, useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import styles from "./Integrations.module.css";

/** What to paste in GitHub, just made (on connecting or rotating): on screen until the admin says it is copied. */
interface FreshSecret {
	kind: "connected" | "rotated";
	integrationId: string;
	label: string;
	url: string;
	secret: string;
}

/**
 * Settings → Integraciones → GitHub (workspace admins): the connected repositories with
 * their events address, the last event that arrived and their moves; connecting one shows
 * the address and the secret once, with the steps to paste them in GitHub.
 */
export default function GithubPage() {
	const t = useT();
	const toast = useToast();
	const { workspace } = useShell();
	const ws = workspace?.id ?? "";
	const list = useGithubIntegrations(workspace?.id);
	const update = useUpdateGithubIntegration(ws);
	const rotate = useRotateGithubSecret(ws);
	const disconnect = useDisconnectGithub(ws);
	const rotating = useTargetDialog<GithubIntegrationDTO>();
	const disconnecting = useTargetDialog<GithubIntegrationDTO>();
	const [dialogError, setDialogError] = useState<string | null>(null);
	const [connecting, setConnecting] = useState(false);
	// The secret lives only here, until the admin says they copied it: never in the query cache.
	const [fresh, setFresh] = useState<FreshSecret | null>(null);
	const [rotated, setRotated] = useState(false);
	const urlCopyRef = useRef<HTMLButtonElement>(null);
	const secretCopyRef = useRef<HTMLButtonElement>(null);
	useDocumentTitle(t("integrations.github"), workspace?.name);
	useEffect(() => {
		if (!rotating.open && !disconnecting.open) setDialogError(null);
	}, [rotating.open, disconnecting.open]);
	if (!workspace) return null;
	const items = list.data;
	const full = (items?.length ?? 0) >= GITHUB_INTEGRATIONS_PER_WORKSPACE;

	async function setMove(
		integration: GithubIntegrationDTO,
		patch: Omit<UpdateGithubIntegrationInput, "label">,
	) {
		if (update.isPending) return;
		try {
			await update.mutateAsync({ id: integration.id, ...patch });
			toast.show({ title: t("github.saved"), tone: "success" });
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
		}
	}

	async function confirmRotate() {
		const integration = rotating.item;
		if (!integration) return;
		setDialogError(null);
		try {
			const result = await rotate.mutateAsync(integration.id);
			// The answer holds the new secret: shown below, forgotten by the mutation now.
			rotate.reset();
			setFresh({
				kind: "rotated",
				integrationId: integration.id,
				label: result.integration.label,
				url: result.integration.eventsUrl,
				secret: result.secret,
			});
			setRotated(true);
			toast.show({ title: t("github.rotated"), tone: "success" });
			rotating.close();
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	async function confirmDisconnect() {
		const integration = disconnecting.item;
		if (!integration) return;
		setDialogError(null);
		try {
			await disconnect.mutateAsync(integration.id);
			if (fresh?.integrationId === integration.id) setFresh(null);
			toast.show({ title: t("github.disconnected"), tone: "success" });
			disconnecting.finish();
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	const openRotate =
		(integration: GithubIntegrationDTO) => (context: MenuSelectContext) => {
			setRotated(false);
			rotating.openFor(integration)(context);
		};

	return (
		<div className={styles.page}>
			<section className={styles.page}>
				<SectionHeader
					title={t("github.title")}
					description={t("github.description")}
					actions={
						<Button
							variant="primary"
							disabled={full}
							onClick={() => setConnecting(true)}
						>
							{t("github.connect")}
						</Button>
					}
				/>
				{full ? (
					<Notice>
						{t("github.limit", { max: GITHUB_INTEGRATIONS_PER_WORKSPACE })}
					</Notice>
				) : null}
				{fresh ? (
					<FreshBlock
						fresh={fresh}
						urlCopyRef={urlCopyRef}
						secretCopyRef={secretCopyRef}
						onDismiss={() => setFresh(null)}
					/>
				) : null}
				{list.isError ? (
					<ErrorState
						message={t("github.loadError")}
						onRetry={() => list.refetch()}
					/>
				) : !items ? (
					<Skeleton width="60%" height={20} />
				) : items.length === 0 ? (
					<EmptyState
						title={t("github.empty.title")}
						description={t("github.empty.description")}
					/>
				) : (
					<ul aria-label={t("github.list")} className={styles.list}>
						{items.map((integration) => (
							<GithubRow
								key={integration.id}
								integration={integration}
								onMove={(patch) => void setMove(integration, patch)}
								onRotate={openRotate(integration)}
								onDisconnect={disconnecting.openFor(integration)}
							/>
						))}
					</ul>
				)}
			</section>
			<ConnectDialog
				open={connecting}
				onOpenChange={setConnecting}
				workspaceId={workspace.id}
				returnFocusTo={urlCopyRef}
				onConnected={(made) => {
					setFresh(made);
					toast.show({ title: t("github.connected"), tone: "success" });
				}}
			/>
			<ConfirmDialog
				{...rotating.dialogProps}
				returnFocusTo={
					rotated ? secretCopyRef : rotating.dialogProps.returnFocusTo
				}
				title={t("github.rotateTitle")}
				description={t("github.rotateHelp")}
				confirmLabel={t("github.rotate")}
				pending={rotate.isPending}
				error={dialogError}
				onConfirm={confirmRotate}
			/>
			<ConfirmDialog
				{...disconnecting.dialogProps}
				title={t("github.disconnectTitle")}
				description={t("github.disconnectHelp", {
					label: disconnecting.item?.label ?? "",
				})}
				confirmLabel={t("github.disconnect")}
				pending={disconnect.isPending}
				error={dialogError}
				onConfirm={confirmDisconnect}
			/>
		</div>
	);
}

/** The address and the secret just made, with GitHub's steps in order; the secret is never shown again. */
function FreshBlock({
	fresh,
	urlCopyRef,
	secretCopyRef,
	onDismiss,
}: {
	fresh: FreshSecret;
	urlCopyRef: RefObject<HTMLButtonElement | null>;
	secretCopyRef: RefObject<HTMLButtonElement | null>;
	onDismiss(): void;
}) {
	const t = useT();
	const titleId = useId();
	const secret = (
		<CodeBlock
			text={fresh.secret}
			copyLabel={t("github.copySecret")}
			copyRef={secretCopyRef}
		/>
	);
	return (
		<div className={styles.fresh} role="status" aria-labelledby={titleId}>
			<p id={titleId} className={styles.freshTitle}>
				{fresh.kind === "connected"
					? t("github.fresh.title", { label: fresh.label })
					: t("github.fresh.rotatedTitle", { label: fresh.label })}
			</p>
			<p>{t("github.fresh.help")}</p>
			<ol aria-label={t("github.steps")} className={styles.steps}>
				{fresh.kind === "connected" ? (
					<>
						<li>{t("github.step.open")}</li>
						<li>
							<p>{t("github.step.url")}</p>
							<CodeBlock
								text={fresh.url}
								copyLabel={t("github.copyUrl")}
								copyRef={urlCopyRef}
							/>
						</li>
						<li>{t("github.step.json")}</li>
						<li>
							<p>{t("github.step.secret")}</p>
							{secret}
						</li>
						<li>{t("github.step.events")}</li>
						<li>{t("github.step.save")}</li>
					</>
				) : (
					<>
						<li>{t("github.step.edit")}</li>
						<li>
							<p>{t("github.step.newSecret")}</p>
							{secret}
						</li>
						<li>{t("github.step.update")}</li>
					</>
				)}
			</ol>
			<div>
				<Button onClick={onDismiss}>{t("github.fresh.dismiss")}</Button>
			</div>
		</div>
	);
}

/** "Conectar un repositorio": a name to recognise it by; the server answers with the address and the secret. */
function ConnectDialog({
	open,
	onOpenChange,
	workspaceId,
	returnFocusTo,
	onConnected,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	workspaceId: string;
	returnFocusTo: RefObject<HTMLElement | null>;
	onConnected(made: FreshSecret): void;
}) {
	const t = useT();
	const id = useId();
	const connect = useConnectGithub(workspaceId);
	const [label, setLabel] = useState("");
	const [error, setError] = useState<string | undefined>();
	const [formError, setFormError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setLabel("");
		setError(undefined);
		setFormError(null);
	}, [open]);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setFormError(null);
		const name = label.trim();
		if (name === "") return setError(t("validation.required"));
		setError(undefined);
		try {
			const made = await connect.mutateAsync({ label: name });
			// The answer holds the secret: the page keeps it on screen; the mutation forgets it now.
			connect.reset();
			onConnected({
				kind: "connected",
				integrationId: made.integration.id,
				label: made.integration.label,
				url: made.integration.eventsUrl,
				secret: made.secret,
			});
			onOpenChange(false);
		} catch (e) {
			const described = describeError(e, { fields: ["label"] });
			if (described.field) setError(described.field.message);
			else setFormError(described.form ?? t("errors.generic"));
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			returnFocusTo={returnFocusTo}
			title={t("github.form.title")}
			description={t("github.form.description")}
			footer={
				<>
					<Button onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						type="submit"
						form={`${id}-form`}
						variant="primary"
						loading={connect.isPending}
					>
						{t("github.form.submit")}
					</Button>
				</>
			}
		>
			<form
				id={`${id}-form`}
				className={styles.form}
				onSubmit={submit}
				noValidate
			>
				<FormError message={formError} />
				<Field
					label={t("github.form.label")}
					hint={t("github.form.labelHint")}
					error={error}
					required
				>
					<Input
						value={label}
						autoComplete="off"
						spellCheck={false}
						maxLength={100}
						placeholder={t("github.form.labelPlaceholder")}
						onChange={(e) => setLabel(e.target.value)}
					/>
				</Field>
			</form>
		</Dialog>
	);
}

function GithubRow({
	integration,
	onMove,
	onRotate,
	onDisconnect,
}: {
	integration: GithubIntegrationDTO;
	onMove(patch: { moveOnOpen?: boolean; moveOnMerge?: boolean }): void;
	onRotate(context: MenuSelectContext): void;
	onDisconnect: ReturnType<TargetDialog<GithubIntegrationDTO>["openFor"]>;
}) {
	const t = useT();
	const { locale } = useLocale();
	const items: MenuItem[] = [
		{ id: "rotate", label: t("github.rotate"), onSelect: onRotate },
		{ separator: true },
		{
			id: "disconnect",
			label: t("github.disconnect"),
			tone: "danger",
			onSelect: onDisconnect,
		},
	];
	return (
		<li className={styles.item}>
			<div className={styles.head}>
				<h3 className={styles.url}>{integration.label}</h3>
				<Menu
					align="end"
					trigger={
						<Button
							size="sm"
							variant="ghost"
							aria-label={t("github.actionsOf", { label: integration.label })}
						>
							<MoreIcon />
						</Button>
					}
					items={items}
				/>
			</div>
			<p className={styles.meta}>{t("github.eventsUrl")}</p>
			<CodeBlock text={integration.eventsUrl} copyLabel={t("github.copyUrl")} />
			<p className={styles.meta}>
				{integration.lastEventAt === null
					? t("github.lastEvent.none")
					: t("github.lastEvent.at", {
							date: formatAbsolute(integration.lastEventAt, locale),
						})}
			</p>
			<div className={styles.switches}>
				<SwitchRow
					name={t("github.moveOnOpen")}
					help={t("github.moveOnOpen.help")}
					checked={integration.moveOnOpen}
					onChange={(on) => onMove({ moveOnOpen: on })}
				/>
				<SwitchRow
					name={t("github.moveOnMerge")}
					help={t("github.moveOnMerge.help")}
					checked={integration.moveOnMerge}
					onChange={(on) => onMove({ moveOnMerge: on })}
				/>
			</div>
		</li>
	);
}

/** A labelled switch with one line of help (as in Ajustes → Avisos). */
function SwitchRow({
	name,
	help,
	checked,
	onChange,
}: {
	name: string;
	help: string;
	checked: boolean;
	onChange(on: boolean): void;
}) {
	const id = useId();
	return (
		<label className={styles.switchRow}>
			<input
				type="checkbox"
				role="switch"
				className={styles.switch}
				aria-checked={checked}
				aria-labelledby={`${id}-name`}
				aria-describedby={`${id}-help`}
				checked={checked}
				onChange={(e) => onChange(e.target.checked)}
			/>
			<span className={styles.choiceText}>
				<span id={`${id}-name`}>{name}</span>
				<small id={`${id}-help`}>{help}</small>
			</span>
		</label>
	);
}
