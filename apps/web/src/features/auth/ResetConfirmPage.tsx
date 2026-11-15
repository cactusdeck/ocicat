import { ResetConfirmInput } from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError } from "../../api/client";
import { useConfirmPasswordReset } from "../../api/queries";
import { useT } from "../../i18n";
import { Button, Field, Input } from "../../ui";
import { FormError } from "../common/FormError";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import styles from "./AuthForm.module.css";
import { AuthLayout } from "./AuthLayout";

const FIELDS = ["password", "confirm"] as const;

export default function ResetConfirmPage() {
	const t = useT();
	const { token = "" } = useParams();
	const confirm = useConfirmPasswordReset();
	const form = useFormErrors(FIELDS);
	const [password, setPassword] = useState("");
	const [again, setAgain] = useState("");
	const [done, setDone] = useState(false);

	if (done) {
		return (
			<AuthLayout title={t("auth.resetConfirm.doneTitle")}>
				<div className={styles.center}>
					<p>{t("auth.resetConfirm.done")}</p>
					<Link className={styles.buttonLink} to="/login">
						{t("auth.resetConfirm.signIn")}
					</Link>
				</div>
			</AuthLayout>
		);
	}

	if (confirm.error instanceof ApiError && confirm.error.code === "expired") {
		return (
			<AuthLayout title={t("auth.resetConfirm.expiredTitle")}>
				<div className={styles.center}>
					<p>{t("auth.resetConfirm.expired")}</p>
					<Link className={styles.buttonLink} to="/reset">
						{t("auth.resetConfirm.askAgain")}
					</Link>
				</div>
			</AuthLayout>
		);
	}

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (confirm.isPending) return;
		const result = validate(ResetConfirmInput, { token, password }, [
			"password",
		]);
		const errors = result.ok ? {} : result.errors;
		if (!errors.password && !again) errors.confirm = t("validation.required");
		else if (!errors.password && again !== password) {
			errors.confirm = t("validation.mismatch");
		}
		if (!result.ok || Object.keys(errors).length > 0) return form.fail(errors);
		form.clear();
		try {
			await confirm.mutateAsync(result.data);
			setDone(true);
		} catch (error) {
			form.failFrom(error);
		}
	}

	return (
		<AuthLayout
			title={t("auth.resetConfirm.title")}
			subtitle={t("auth.resetConfirm.subtitle")}
		>
			<form
				ref={form.formRef}
				className={styles.form}
				onSubmit={onSubmit}
				noValidate
			>
				{/* Tells password managers this is a new password for an account; not for people. */}
				<input
					type="text"
					name="username"
					autoComplete="username"
					value=""
					readOnly
					tabIndex={-1}
					aria-hidden="true"
					className={styles.srOnly}
				/>
				<FormError message={form.formError} />
				<Field
					label={t("auth.resetConfirm.password")}
					hint={t("auth.password.hint")}
					error={form.fieldErrors.password}
					required
				>
					<Input
						type="password"
						name="password"
						autoComplete="new-password"
						value={password}
						onChange={(e) => setPassword(e.target.value)}
					/>
				</Field>
				<Field
					label={t("auth.resetConfirm.confirm")}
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
				<Button
					type="submit"
					variant="primary"
					className={styles.submit}
					loading={confirm.isPending}
				>
					{t("auth.resetConfirm.submit")}
				</Button>
			</form>
		</AuthLayout>
	);
}
