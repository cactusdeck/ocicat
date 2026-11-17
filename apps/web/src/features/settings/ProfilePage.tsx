import {
	ChangePasswordInput,
	UpdateProfileInput,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { useChangePassword, useUpdateProfile } from "../../api/queries";
import { type Density, useDensity } from "../../app/density";
import { useTheme } from "../../app/theme";
import { type Locale, useLocale, useT } from "../../i18n";
import { Button, Field, Input, Select, useToast } from "../../ui";
import { FormError } from "../common/FormError";
import { SectionHeader } from "../common/SectionHeader";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import styles from "./Settings.module.css";

export default function ProfilePage() {
	const t = useT();
	const { workspace } = useShell();
	useDocumentTitle(t("settings.nav.profile"), workspace?.name);
	return (
		<>
			<div className={styles.section}>
				<NameSection />
			</div>
			<div className={styles.section}>
				<PreferencesSection />
			</div>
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
						{me.user.emailVerified ? null : (
							<small>{t("profile.unverified")}</small>
						)}
					</div>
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

function PreferencesSection() {
	const t = useT();
	const toast = useToast();
	const { pref, setPref } = useTheme();
	const { density, setDensity } = useDensity();
	const { locale, setLocale } = useLocale();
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
				<Field label={t("profile.language")}>
					<Select
						value={locale}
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
