import { SetupInput } from "@cactusdeck/pulso-shared";
import { type FormEvent, useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { useInstance, useSetup } from "../../api/queries";
import { useT } from "../../i18n";
import { Button, Field, Input } from "../../ui";
import { FormError } from "../common/FormError";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import styles from "./AuthForm.module.css";
import { AuthLayout } from "./AuthLayout";

const FIELDS = [
	"instanceName",
	"workspaceName",
	"name",
	"email",
	"password",
] as const;
type Values = Record<(typeof FIELDS)[number], string>;

export default function SetupPage() {
	const t = useT();
	const navigate = useNavigate();
	const instance = useInstance();
	const setup = useSetup();
	const form = useFormErrors(FIELDS);
	const [values, setValues] = useState<Values>({
		instanceName: "",
		workspaceName: "",
		name: "",
		email: "",
		password: "",
	});
	// Once the form is sent, setupDone flips; that must not bounce the page away before we navigate.
	const submitted = useRef(false);

	if (instance.data?.setupDone && !submitted.current) {
		return <Navigate to="/" replace />;
	}

	const bind = (name: keyof Values) => ({
		name,
		value: values[name],
		onChange: (e: { target: { value: string } }) =>
			setValues((v) => ({ ...v, [name]: e.target.value })),
	});

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (setup.isPending) return;
		const result = validate(SetupInput, values, FIELDS);
		if (!result.ok) return form.fail(result.errors);
		form.clear();
		submitted.current = true;
		try {
			const { workspace } = await setup.mutateAsync(result.data);
			navigate(`/w/${workspace.slug}`, { replace: true });
		} catch (error) {
			submitted.current = false;
			form.failFrom(error);
		}
	}

	return (
		<AuthLayout
			title={t("auth.setup.title")}
			subtitle={t("auth.setup.subtitle")}
		>
			<form
				ref={form.formRef}
				className={styles.form}
				onSubmit={onSubmit}
				noValidate
			>
				<FormError message={form.formError} />
				<fieldset className={styles.group}>
					<legend className={styles.legend}>{t("auth.setup.instance")}</legend>
					<Field
						label={t("auth.setup.instanceName")}
						error={form.fieldErrors.instanceName}
						required
					>
						<Input {...bind("instanceName")} autoComplete="organization" />
					</Field>
					<Field
						label={t("auth.setup.workspaceName")}
						hint={t("auth.setup.workspaceHint")}
						error={form.fieldErrors.workspaceName}
						required
					>
						<Input {...bind("workspaceName")} />
					</Field>
				</fieldset>
				<fieldset className={styles.group}>
					<legend className={styles.legend}>{t("auth.setup.account")}</legend>
					<Field
						label={t("auth.setup.name")}
						error={form.fieldErrors.name}
						required
					>
						<Input {...bind("name")} autoComplete="name" />
					</Field>
					<Field
						label={t("auth.login.email")}
						error={form.fieldErrors.email}
						required
					>
						<Input {...bind("email")} type="email" autoComplete="username" />
					</Field>
					<Field
						label={t("auth.login.password")}
						hint={t("auth.password.hint")}
						error={form.fieldErrors.password}
						required
					>
						<Input
							{...bind("password")}
							type="password"
							autoComplete="new-password"
						/>
					</Field>
				</fieldset>
				<Button
					type="submit"
					variant="primary"
					className={styles.submit}
					loading={setup.isPending}
				>
					{t("auth.setup.submit")}
				</Button>
			</form>
		</AuthLayout>
	);
}
