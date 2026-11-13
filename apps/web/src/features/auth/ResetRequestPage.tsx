import { ResetRequestInput } from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { useInstance, useRequestPasswordReset } from "../../api/queries";
import { useT } from "../../i18n";
import { Button, Field, Input } from "../../ui";
import { FormError } from "../common/FormError";
import { Notice } from "../common/Notice";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import styles from "./AuthForm.module.css";
import { AuthLayout } from "./AuthLayout";

const FIELDS = ["email"] as const;

export default function ResetRequestPage() {
	const t = useT();
	const instance = useInstance();
	const request = useRequestPasswordReset();
	const form = useFormErrors(FIELDS);
	const [email, setEmail] = useState("");
	const [sent, setSent] = useState(false);

	const back = (
		<p className={styles.links}>
			<Link className={styles.link} to="/login">
				{t("auth.reset.back")}
			</Link>
		</p>
	);

	// Without outgoing mail a reset form could not send anything: say who can help instead.
	if (instance.data && !instance.data.mail) {
		return (
			<AuthLayout title={t("auth.reset.title")}>
				<Notice>{t("auth.reset.noMail")}</Notice>
				{back}
			</AuthLayout>
		);
	}

	if (sent) {
		return (
			<AuthLayout title={t("auth.reset.sentTitle")}>
				<div className={styles.center}>
					<p>{t("auth.reset.sent")}</p>
				</div>
				{back}
			</AuthLayout>
		);
	}

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (request.isPending) return;
		const result = validate(ResetRequestInput, { email }, FIELDS);
		if (!result.ok) return form.fail(result.errors);
		form.clear();
		try {
			await request.mutateAsync(result.data);
			setSent(true);
		} catch (error) {
			form.failFrom(error);
		}
	}

	return (
		<AuthLayout
			title={t("auth.reset.title")}
			subtitle={t("auth.reset.subtitle")}
		>
			<form
				ref={form.formRef}
				className={styles.form}
				onSubmit={onSubmit}
				noValidate
			>
				<FormError message={form.formError} />
				<Field
					label={t("auth.login.email")}
					error={form.fieldErrors.email}
					required
				>
					<Input
						type="email"
						name="email"
						autoComplete="username"
						value={email}
						onChange={(e) => setEmail(e.target.value)}
					/>
				</Field>
				<Button
					type="submit"
					variant="primary"
					className={styles.submit}
					loading={request.isPending}
				>
					{t("auth.reset.submit")}
				</Button>
			</form>
			{back}
		</AuthLayout>
	);
}
