import {
	SaveSmtpSettingsInput,
	SMTP_SECURITIES,
	type SmtpSecurity,
	type SmtpSettingsDTO,
} from "@ocicat/shared";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import {
	useMailSettings,
	useSendTestMail,
	useUpdateMailSettings,
} from "../../api/mail";
import { type MessageKey, useT } from "../../i18n";
import { Button, Field, Input, Select, useToast } from "../../ui";
import { CheckRow } from "../common/CheckRow";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { FormError } from "../common/FormError";
import { Notice } from "../common/Notice";
import { SectionHeader } from "../common/SectionHeader";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFormErrors } from "../common/useFormErrors";
import { describeError, validate } from "../common/validation";
import settings from "../settings/Settings.module.css";
import { useShell } from "../shell/ShellContext";
import styles from "./Admin.module.css";

const SECURITY_KEY: Record<SmtpSecurity, MessageKey> = {
	tls: "admin.mail.security.tls",
	starttls: "admin.mail.security.starttls",
	none: "admin.mail.security.none",
};

/**
 * Administration → Email: the SMTP server Ocicat sends with. Saved from here, or set by
 * `OCICAT_SMTP_URL` (then read only: the environment wins). The password is write-only.
 */
export default function MailPage() {
	const t = useT();
	const mail = useMailSettings();
	// Bumped when the configuration is removed, so the form starts empty again.
	const [round, setRound] = useState(0);
	const clear = useClearDialog(() => setRound((n) => n + 1));
	useDocumentTitle(t("admin.mail.title"), t("admin.title"));

	let body: ReactNode;
	if (mail.isError)
		body = (
			<ErrorState
				message={t("admin.mail.loadError")}
				onRetry={() => mail.refetch()}
			/>
		);
	else if (!mail.data)
		body = (
			<div className={styles.mail} aria-busy="true">
				<Skeleton height={32} />
				<Skeleton height={32} width="60%" />
			</div>
		);
	else
		body = (
			<div className={styles.mail}>
				{mail.data.source === "env" ? (
					<EnvSettings settings={mail.data} />
				) : (
					<MailForm key={round} saved={mail.data} />
				)}
				{mail.data.source === "none" ? null : <TestMail />}
				{mail.data.source === "settings" ? (
					<div className={styles.dangerZone}>
						<Button
							variant="ghost"
							onClick={(e) => clear.openFrom(e.currentTarget)}
						>
							{t("admin.mail.clear")}
						</Button>
						<p className={settings.fieldNote}>{t("admin.mail.clearHelp")}</p>
					</div>
				) : null}
			</div>
		);

	return (
		<section>
			<SectionHeader
				title={t("admin.mail.title")}
				description={t("admin.mail.description")}
			/>
			{body}
			<ConfirmDialog
				{...clear.dialogProps}
				title={t("admin.mail.clearTitle")}
				description={t("admin.mail.clearDescription")}
				confirmLabel={t("admin.mail.clear")}
			/>
		</section>
	);
}

/** What the environment set, without its password: nothing here can change it. */
function EnvSettings({ settings: s }: { settings: SmtpSettingsDTO }) {
	const t = useT();
	const titleId = useId();
	const notSet = t("admin.mail.notSet");
	const sender = s.fromAddress
		? s.fromName
			? `${s.fromName} <${s.fromAddress}>`
			: s.fromAddress
		: notSet;
	const facts: [string, string][] = [
		[t("admin.mail.host"), s.host ?? notSet],
		[t("admin.mail.port"), s.port === null ? notSet : String(s.port)],
		[
			t("admin.mail.security"),
			s.security ? t(SECURITY_KEY[s.security]) : notSet,
		],
		[t("admin.mail.username"), s.username ?? notSet],
		[t("admin.mail.sender"), sender],
	];
	return (
		<section aria-labelledby={titleId} className={styles.envCard}>
			<h3 id={titleId} className={styles.envTitle}>
				{t("admin.mail.env.title")}
			</h3>
			<p className={styles.envHelp}>{t("admin.mail.env.help")}</p>
			<dl className={styles.facts}>
				{facts.map(([label, value]) => (
					<div key={label} className={styles.fact}>
						<dt>{label}</dt>
						<dd>{value}</dd>
					</div>
				))}
			</dl>
		</section>
	);
}

interface Draft {
	host: string;
	port: string;
	security: SmtpSecurity;
	username: string;
	fromAddress: string;
	fromName: string;
}

const draftOf = (s: SmtpSettingsDTO): Draft => ({
	host: s.host ?? "",
	port: s.port === null ? "587" : String(s.port),
	security: s.security ?? "starttls",
	username: s.username ?? "",
	fromAddress: s.fromAddress ?? "",
	fromName: s.fromName ?? "",
});

const sameDraft = (a: Draft, b: Draft) =>
	(Object.keys(a) as (keyof Draft)[]).every((k) => a[k] === b[k]);

const FIELDS = [
	"host",
	"port",
	"security",
	"username",
	"password",
	"fromAddress",
	"fromName",
] as const;

const blankToNull = (text: string) => (text.trim() === "" ? null : text);

/** The saved configuration (or none yet). An empty password keeps the saved one; removing it is explicit. */
function MailForm({ saved }: { saved: SmtpSettingsDTO }) {
	const t = useT();
	const toast = useToast();
	const update = useUpdateMailSettings();
	const form = useFormErrors(FIELDS);
	const [draft, setDraft] = useState<Draft>(() => draftOf(saved));
	// What the draft started from (reset on save): a refetch must not make untouched fields look edited.
	const [baseline, setBaseline] = useState<Draft>(() => draftOf(saved));
	const [password, setPassword] = useState("");
	const [removePassword, setRemovePassword] = useState(false);
	const dirty =
		!sameDraft(draft, baseline) || password !== "" || removePassword;
	const set = (over: Partial<Draft>) => setDraft((d) => ({ ...d, ...over }));

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (update.isPending || !dirty) return;
		const port = draft.port.trim();
		const values = {
			host: draft.host,
			port: port === "" ? undefined : Number(port),
			security: draft.security,
			username: blankToNull(draft.username),
			...(removePassword
				? { password: null }
				: password !== ""
					? { password }
					: {}),
			fromAddress: draft.fromAddress,
			fromName: blankToNull(draft.fromName),
		};
		const checked = validate(SaveSmtpSettingsInput, values, [
			"host",
			"port",
			"fromAddress",
		]);
		if (!checked.ok) {
			const errors = { ...checked.errors };
			const required = t("validation.required");
			// The generic texts speak of characters and slugs; say what a server and a port look like.
			if (errors.host && errors.host !== required)
				errors.host = t("admin.mail.hostInvalid");
			if (errors.port && errors.port !== required)
				errors.port = t("admin.mail.portInvalid");
			return form.fail(errors);
		}
		form.clear();
		try {
			const answer = await update.mutateAsync(checked.data);
			const next = draftOf(answer);
			setDraft(next);
			setBaseline(next);
			setPassword("");
			setRemovePassword(false);
			// Save disables itself: keep the keyboard in the form.
			form.formRef.current?.focus();
			toast.show({ title: t("common.saved"), tone: "success" });
		} catch (error) {
			form.failFrom(error);
		}
	}

	return (
		<form
			ref={form.formRef}
			tabIndex={-1}
			aria-label={t("admin.mail.form")}
			className={`${settings.formCard} ${styles.mailForm}`}
			onSubmit={onSubmit}
			noValidate
		>
			{saved.source === "none" ? <Notice>{t("admin.mail.none")}</Notice> : null}
			<FormError message={form.formError} />
			<Field
				label={t("admin.mail.host")}
				hint={t("admin.mail.hostHint")}
				error={form.fieldErrors.host}
				required
			>
				<Input
					name="host"
					autoCapitalize="none"
					autoComplete="off"
					spellCheck={false}
					value={draft.host}
					onChange={(e) => set({ host: e.target.value })}
				/>
			</Field>
			<Field
				label={t("admin.mail.port")}
				error={form.fieldErrors.port}
				required
			>
				<Input
					name="port"
					inputMode="numeric"
					autoComplete="off"
					value={draft.port}
					onChange={(e) => set({ port: e.target.value })}
				/>
			</Field>
			<Field label={t("admin.mail.security")} error={form.fieldErrors.security}>
				<Select
					value={draft.security}
					onValueChange={(v) =>
						set({
							security: SMTP_SECURITIES.find((s) => s === v) ?? draft.security,
						})
					}
					options={SMTP_SECURITIES.map((s) => ({
						value: s,
						label: t(SECURITY_KEY[s]),
					}))}
				/>
			</Field>
			<Field
				label={t("admin.mail.username")}
				hint={t("admin.mail.usernameHint")}
				error={form.fieldErrors.username}
			>
				<Input
					name="username"
					autoCapitalize="none"
					autoComplete="off"
					spellCheck={false}
					value={draft.username}
					onChange={(e) => set({ username: e.target.value })}
				/>
			</Field>
			<Field
				label={t("admin.mail.password")}
				hint={t(
					removePassword
						? "admin.mail.passwordRemoved"
						: saved.hasPassword
							? "admin.mail.passwordKeep"
							: "admin.mail.passwordHint",
				)}
				error={form.fieldErrors.password}
			>
				<Input
					name="password"
					type="password"
					autoComplete="new-password"
					disabled={removePassword}
					value={password}
					onChange={(e) => setPassword(e.target.value)}
				/>
			</Field>
			{saved.hasPassword ? (
				<CheckRow
					flush
					checked={removePassword}
					onChange={(checked) => {
						setRemovePassword(checked);
						if (checked) setPassword("");
					}}
				>
					{t("admin.mail.removePassword")}
				</CheckRow>
			) : null}
			<Field
				label={t("admin.mail.fromAddress")}
				error={form.fieldErrors.fromAddress}
				required
			>
				<Input
					name="fromAddress"
					type="email"
					autoComplete="off"
					value={draft.fromAddress}
					onChange={(e) => set({ fromAddress: e.target.value })}
				/>
			</Field>
			<Field
				label={t("admin.mail.fromName")}
				hint={t("admin.mail.fromNameHint")}
				error={form.fieldErrors.fromName}
			>
				<Input
					name="fromName"
					autoComplete="off"
					value={draft.fromName}
					onChange={(e) => set({ fromName: e.target.value })}
				/>
			</Field>
			<div className={settings.formActions}>
				<Button
					type="submit"
					variant="primary"
					loading={update.isPending}
					disabled={!dirty}
				>
					{t("common.save")}
				</Button>
			</div>
		</form>
	);
}

type TestOutcome = { ok: true } | { ok: false; message: string };

/** Sends a test mail to the admin's own address with the configuration in force and says how it went. */
function TestMail() {
	const t = useT();
	const { me } = useShell();
	const send = useSendTestMail();
	const [outcome, setOutcome] = useState<TestOutcome | null>(null);
	const email = me.user.email ?? "";

	async function run() {
		if (send.isPending) return;
		setOutcome(null);
		try {
			const answer = await send.mutateAsync();
			setOutcome(
				answer.ok
					? { ok: true }
					: {
							ok: false,
							message: t("admin.mail.testFailed", { error: answer.error }),
						},
			);
		} catch (error) {
			setOutcome({
				ok: false,
				message: describeError(error).form ?? t("errors.generic"),
			});
		}
	}

	return (
		<div className={settings.stack}>
			<div>
				<Button loading={send.isPending} onClick={() => void run()}>
					{t("admin.mail.test")}
				</Button>
			</div>
			<p className={settings.fieldNote}>{t("admin.mail.testHelp")}</p>
			<div role="status">
				{outcome?.ok ? (
					<p className={styles.testOk}>{t("admin.mail.testSent", { email })}</p>
				) : null}
			</div>
			<FormError message={outcome && !outcome.ok ? outcome.message : null} />
		</div>
	);
}

/**
 * "Quitar configuración": asks first, then removes the saved configuration (the installation stops
 * sending mail). The dialog lives on the page, above the button the removal takes away, so it can
 * finish closing and hand the focus to the page heading.
 */
function useClearDialog(onCleared: () => void) {
	const t = useT();
	const toast = useToast();
	const update = useUpdateMailSettings();
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const returnFocusTo = useRef<HTMLElement | null>(null);

	async function confirm() {
		if (update.isPending) return;
		try {
			await update.mutateAsync({ clear: true });
			returnFocusTo.current = document.querySelector<HTMLElement>("main h1");
			setOpen(false);
			onCleared();
			toast.show({ title: t("admin.mail.cleared"), tone: "success" });
		} catch (e) {
			setError(describeError(e).form ?? t("errors.generic"));
		}
	}

	return {
		/** Opens the dialog; cancelling returns the focus to `trigger`. */
		openFrom(trigger: HTMLElement) {
			returnFocusTo.current = trigger;
			setError(null);
			setOpen(true);
		},
		dialogProps: {
			open,
			onOpenChange: setOpen,
			returnFocusTo,
			pending: update.isPending,
			error,
			onConfirm: () => void confirm(),
		},
	};
}
