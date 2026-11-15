import { LoginInput } from "@cactusdeck/pulso-shared";
import { type FormEvent, useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { useInstance, useLogin, useMe } from "../../api/queries";
import { type MessageKey, useT } from "../../i18n";
import { Button, Field, Input } from "../../ui";
import { FormError } from "../common/FormError";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import styles from "./AuthForm.module.css";
import { AuthLayout } from "./AuthLayout";
import { isServerPath, safeNext } from "./next";
import { OAuthButtons } from "./OAuthButtons";

const FIELDS = ["email", "password"] as const;
const ERROR_KEYS: Record<string, MessageKey> = {
	forbidden: "auth.login.error.forbidden",
	expired: "auth.login.error.expired",
	conflict: "auth.login.error.conflict",
	unavailable: "auth.login.error.unavailable",
};

export default function LoginPage() {
	const t = useT();
	const navigate = useNavigate();
	const [params] = useSearchParams();
	const next = safeNext(params.get("next"));
	const errorCode = params.get("error");
	const instance = useInstance();
	const me = useMe();
	const login = useLogin();
	const form = useFormErrors(FIELDS);
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");

	const alreadyIn = me.isSuccess;
	useEffect(() => {
		if (alreadyIn && isServerPath(next)) window.location.assign(next);
	}, [alreadyIn, next]);
	if (alreadyIn) {
		if (isServerPath(next)) return null;
		return <Navigate to={next ?? "/"} replace />;
	}

	// A provider sign-in that failed lands here with ?error=<code>.
	const providerError = errorCode
		? t(ERROR_KEYS[errorCode] ?? "errors.generic")
		: null;

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (login.isPending) return;
		const result = validate(LoginInput, { email, password }, FIELDS);
		if (!result.ok) return form.fail(result.errors);
		form.clear();
		try {
			await login.mutateAsync(result.data);
			// Back to the OAuth authorize step, which the server answers (not the router).
			if (isServerPath(next)) window.location.assign(next);
			else navigate(next ?? "/", { replace: true });
		} catch (error) {
			form.failFrom(error, "auth.login.error.credentials");
		}
	}

	return (
		<AuthLayout
			title={t("auth.login.title")}
			subtitle={t("auth.login.subtitle")}
		>
			{instance.data ? (
				<OAuthButtons auth={instance.data.auth} next={next} />
			) : null}
			<form
				ref={form.formRef}
				className={styles.form}
				onSubmit={onSubmit}
				noValidate
			>
				<FormError message={form.formError ?? providerError} />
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
				<Field
					label={t("auth.login.password")}
					error={form.fieldErrors.password}
					required
				>
					<Input
						type="password"
						name="password"
						autoComplete="current-password"
						value={password}
						onChange={(e) => setPassword(e.target.value)}
					/>
				</Field>
				<Button
					type="submit"
					variant="primary"
					className={styles.submit}
					loading={login.isPending}
				>
					{t("auth.login.submit")}
				</Button>
			</form>
			<p className={styles.links}>
				<Link className={styles.link} to="/reset">
					{t("auth.login.forgot")}
				</Link>
			</p>
		</AuthLayout>
	);
}
