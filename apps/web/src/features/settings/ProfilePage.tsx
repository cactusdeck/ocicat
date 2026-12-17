import {
	ChangePasswordInput,
	type InstanceDTO,
	type MeDTO,
	UpdateProfileInput,
} from "@ocicat/shared";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useLocation } from "react-router";
import { useRequestEmailVerification } from "../../api/auth";
import { ApiError } from "../../api/client";
import {
	queryKeys,
	useChangePassword,
	useInstance,
	useUpdateProfile,
} from "../../api/queries";
import { type ContentWidth, useContentWidth } from "../../app/contentWidth";
import { type Density, useDensity } from "../../app/density";
import { type TaskView, useTaskView } from "../../app/taskView";
import { useTheme } from "../../app/theme";
import { type Locale, useLocale, useT } from "../../i18n";
import { Button, Field, Input, Select, useToast } from "../../ui";
import { FormError } from "../common/FormError";
import { Notice } from "../common/Notice";
import { SectionHeader } from "../common/SectionHeader";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFormErrors } from "../common/useFormErrors";
import { describeError, validate } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import { NotificationsSection } from "./NotificationsSection";
import { NOTIFICATIONS_SECTION_ID } from "./notificationsAnchor";
import styles from "./Settings.module.css";

export default function ProfilePage() {
	const t = useT();
	const { workspace } = useShell();
	useDocumentTitle(t("settings.nav.profile"), workspace?.name);
	const { hash } = useLocation();
	useEffect(() => {
		// The mailed links lead to `#notifications`: land on that section.
		if (hash === `#${NOTIFICATIONS_SECTION_ID}`)
			document.getElementById(NOTIFICATIONS_SECTION_ID)?.scrollIntoView?.();
	}, [hash]);
	return (
		<>
			<div className={styles.section}>
				<NameSection />
			</div>
			<div className={styles.section}>
				<PreferencesSection />
			</div>
			<NotificationsSection />
			<div className={styles.section}>
				<PasswordSection />
			</div>
		</>
	);
}

function NameSection() {
	const t = useT();
	const toast = useToast();
	const { me } = useShell();
	const update = useUpdateProfile();
	const form = useFormErrors(["name"]);
	const [name, setName] = useState(me.user.name);
	const dirty = name.trim() !== me.user.name;

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (update.isPending || !dirty) return;
		const result = validate(UpdateProfileInput, { name }, ["name"]);
		if (!result.ok) return form.fail(result.errors);
		form.clear();
		try {
			await update.mutateAsync(result.data);
			toast.show({ title: t("common.saved"), tone: "success" });
		} catch (error) {
			form.failFrom(error);
		}
	}

	return (
		<>
			<SectionHeader
				title={t("profile.title")}
				description={t("profile.description")}
			/>
			<form
				ref={form.formRef}
				className={styles.formCard}
				onSubmit={onSubmit}
				noValidate
			>
				<FormError message={form.formError} />
				<Field
					label={t("auth.setup.name")}
					error={form.fieldErrors.name}
					required
				>
					<Input
						name="name"
						autoComplete="name"
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
				</Field>
				{me.user.email ? (
					<div className={styles.readonlyValue}>
						<span>{t("auth.login.email")}</span>
						<span>{me.user.email}</span>
						{me.user.emailVerified ? (
							<small>{t("profile.verified")}</small>
						) : null}
					</div>
				) : null}
				{me.user.email && !me.user.emailVerified ? (
					<VerifyEmail email={me.user.email} />
				) : null}
				<div className={styles.formActions}>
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
		</>
	);
}

/**
 * "Tu correo no está verificado" with the button that mails the link. `sent: false` has three
 * causes, told apart by reading the account and the installation again: verified meanwhile (said,
 * and this goes away), no mail any more (the button turns off and says why), or the mail failed.
 */
function VerifyEmail({ email }: { email: string }) {
	const t = useT();
	const qc = useQueryClient();
	const toast = useToast();
	const instance = useInstance();
	const request = useRequestEmailVerification();
	const noMailId = useId();
	const [sent, setSent] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const noMail = !instance.data?.mail;

	async function send() {
		if (request.isPending) return;
		setSent(false);
		setError(null);
		try {
			if ((await request.mutateAsync()).sent) return setSent(true);
			await Promise.all([
				qc.refetchQueries({ queryKey: queryKeys.me }),
				qc.refetchQueries({ queryKey: queryKeys.instance }),
			]);
			if (qc.getQueryData<MeDTO>(queryKeys.me)?.user.emailVerified)
				toast.show({ title: t("profile.verify.already"), tone: "success" });
			else if (qc.getQueryData<InstanceDTO>(queryKeys.instance)?.mail)
				setError(t("profile.verify.failed"));
		} catch (failure) {
			const wait =
				failure instanceof ApiError &&
				failure.code === "rate_limited" &&
				failure.details?.retryAfterSeconds;
			setError(
				typeof wait === "number"
					? t("profile.verify.rateLimited", { minutes: Math.ceil(wait / 60) })
					: (describeError(failure).form ?? t("errors.generic")),
			);
		}
	}

	return (
		<div className={styles.stack}>
			<Notice>{t("profile.verify.text")}</Notice>
			<div>
				<Button
					loading={request.isPending}
					disabled={noMail}
					aria-describedby={noMail ? noMailId : undefined}
					onClick={() => void send()}
				>
					{t("profile.verify.send")}
				</Button>
			</div>
			{noMail ? (
				<p id={noMailId} className={styles.fieldNote}>
					{t("profile.verify.noMail")}
				</p>
			) : null}
			<div role="status">
				{sent ? (
					<p className={styles.fieldNote}>
						{t("profile.verify.sent", { email })}
					</p>
				) : null}
			</div>
			<FormError message={error} />
		</div>
	);
}

function PreferencesSection() {
	const t = useT();
	const toast = useToast();
	const { pref, setPref } = useTheme();
	const { density, setDensity } = useDensity();
	const { contentWidth, setContentWidth } = useContentWidth();
	const { taskView, setTaskView } = useTaskView();
	const { locale, pending, setLocale } = useLocale();
	const update = useUpdateProfile();
	const failed = () =>
		toast.show({ title: t("errors.generic"), tone: "error" });

	return (
		<>
			<SectionHeader
				title={t("profile.preferences")}
				description={t("profile.preferencesDescription")}
			/>
			<div className={styles.formCard}>
				<Field
					label={t("profile.language")}
					// The new language can take a moment (an extension's words): say it is on its way.
					hint={pending ? t("profile.languageLoading") : undefined}
				>
					<Select
						value={pending ?? locale}
						onValueChange={(value) => {
							setLocale(value as Locale)
								.then(() => update.mutateAsync({ locale: value as Locale }))
								.catch(failed);
						}}
						options={[
							{ value: "es", label: t("locale.es") },
							{ value: "en", label: t("locale.en") },
						]}
					/>
				</Field>
				<Field label={t("profile.theme")}>
					<Select
						value={pref}
						onValueChange={(value) => {
							const next = value as typeof pref;
							setPref(next);
							update.mutateAsync({ theme: next }).catch(failed);
						}}
						options={[
							{ value: "system", label: t("theme.system") },
							{ value: "light", label: t("theme.light") },
							{ value: "dark", label: t("theme.dark") },
						]}
					/>
				</Field>
				<Field label={t("profile.density")} hint={t("profile.densityHint")}>
					<Select
						value={density}
						onValueChange={(value) => {
							const before = density;
							setDensity(value as Density);
							// The profile keeps the choice: if it is not saved, the screen goes back to it.
							update.mutateAsync({ density: value as Density }).catch(() => {
								setDensity(before);
								failed();
							});
						}}
						options={[
							{ value: "comfortable", label: t("density.comfortable") },
							{ value: "compact", label: t("density.compact") },
						]}
					/>
				</Field>
				<Field
					label={t("profile.contentWidth")}
					hint={t("profile.contentWidthHint")}
				>
					<Select
						value={contentWidth}
						onValueChange={(value) => {
							const before = contentWidth;
							setContentWidth(value as ContentWidth);
							// Like the density: the profile keeps it, and a failed save puts the screen back.
							update
								.mutateAsync({ contentWidth: value as ContentWidth })
								.catch(() => {
									setContentWidth(before);
									failed();
								});
						}}
						options={[
							{ value: "contained", label: t("contentWidth.contained") },
							{ value: "full", label: t("contentWidth.full") },
						]}
					/>
				</Field>
				<Field label={t("profile.taskView")} hint={t("profile.taskViewHint")}>
					<Select
						value={taskView}
						onValueChange={(value) => {
							const before = taskView;
							setTaskView(value as TaskView);
							// Like the content width: a failed save puts the choice back.
							update.mutateAsync({ taskView: value as TaskView }).catch(() => {
								setTaskView(before);
								failed();
							});
						}}
						options={[
							{ value: "drawer", label: t("taskView.drawer") },
							{ value: "modal", label: t("taskView.modal") },
						]}
					/>
				</Field>
			</div>
		</>
	);
}

const PASSWORD_FIELDS = ["currentPassword", "newPassword", "confirm"] as const;

function PasswordSection() {
	const t = useT();
	const toast = useToast();
	const { me } = useShell();
	const change = useChangePassword();
	const form = useFormErrors(PASSWORD_FIELDS);
	const [current, setCurrent] = useState("");
	const [next, setNext] = useState("");
	const [again, setAgain] = useState("");

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (change.isPending) return;
		const result = validate(
			ChangePasswordInput,
			{ currentPassword: current, newPassword: next },
			["currentPassword", "newPassword"],
		);
		const errors = result.ok ? {} : { ...result.errors };
		if (!errors.newPassword && again !== next) {
			errors.confirm = again
				? t("validation.mismatch")
				: t("validation.required");
		}
		if (!result.ok || Object.keys(errors).length > 0) return form.fail(errors);
		form.clear();
		try {
			await change.mutateAsync(result.data);
			setCurrent("");
			setNext("");
			setAgain("");
			toast.show({ title: t("profile.passwordChanged"), tone: "success" });
		} catch (error) {
			form.failFrom(error);
		}
	}

	if (!me.user.hasPassword) {
		return (
			<>
				<SectionHeader title={t("profile.password")} />
				<div className={styles.formCard}>
					<p>{t("profile.noPassword")}</p>
				</div>
			</>
		);
	}

	return (
		<>
			<SectionHeader
				title={t("profile.password")}
				description={t("profile.passwordDescription")}
			/>
			<form
				ref={form.formRef}
				className={styles.formCard}
				onSubmit={onSubmit}
				noValidate
			>
				{/* Tells password managers whose password this is; not for people. */}
				<input
					type="text"
					name="username"
					autoComplete="username"
					value={me.user.email ?? ""}
					readOnly
					tabIndex={-1}
					aria-hidden="true"
					className={styles.srOnly}
				/>
				<FormError message={form.formError} />
				<Field
					label={t("profile.currentPassword")}
					error={form.fieldErrors.currentPassword}
					required
				>
					<Input
						type="password"
						name="currentPassword"
						autoComplete="current-password"
						value={current}
						onChange={(e) => setCurrent(e.target.value)}
					/>
				</Field>
				<Field
					label={t("profile.newPassword")}
					hint={t("auth.password.hint")}
					error={form.fieldErrors.newPassword}
					required
				>
					<Input
						type="password"
						name="newPassword"
						autoComplete="new-password"
						value={next}
						onChange={(e) => setNext(e.target.value)}
					/>
				</Field>
				<Field
					label={t("profile.confirmPassword")}
					error={form.fieldErrors.confirm}
					required
				>
					<Input
						type="password"
						name="confirm"
						autoComplete="new-password"
						value={again}
						onChange={(e) => setAgain(e.target.value)}
					/>
				</Field>
				<div className={styles.formActions}>
					<Button type="submit" variant="primary" loading={change.isPending}>
						{t("profile.changePassword")}
					</Button>
				</div>
			</form>
		</>
	);
}
