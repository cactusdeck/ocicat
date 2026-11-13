import type { InvitationPreviewDTO } from "@cactusdeck/pulso-shared";
import { AcceptInvitationInput } from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ApiError } from "../../api/client";
import {
	useAcceptInvitation,
	useInstance,
	useInvitationPreview,
	useMe,
} from "../../api/queries";
import { useLocale, useT } from "../../i18n";
import { Button, Field, Input } from "../../ui";
import { FormError } from "../common/FormError";
import { ROLE_KEY } from "../common/roles";
import { Skeleton } from "../common/Skeleton";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import styles from "./AuthForm.module.css";
import { AuthLayout } from "./AuthLayout";
import { OAuthButtons } from "./OAuthButtons";

const FIELDS = ["email", "name", "password"] as const;

/** `/invite/:token`: creating an account, joining with the session you have, or signing in first. */
export default function AcceptInvitePage() {
	const t = useT();
	const { token = "" } = useParams();
	const preview = useInvitationPreview(token);
	const me = useMe();
	const instance = useInstance();

	if (preview.isPending || me.isPending) {
		return (
			<AuthLayout title={t("common.loading")}>
				<div
					className={styles.form}
					role="status"
					aria-label={t("common.loading")}
				>
					<Skeleton height={16} width="70%" />
					<Skeleton height={32} />
					<Skeleton height={32} />
					<Skeleton height={36} />
				</div>
			</AuthLayout>
		);
	}

	if (preview.isError) {
		const gone =
			preview.error instanceof ApiError &&
			(preview.error.status === 410 || preview.error.status === 404);
		if (gone) {
			return (
				<AuthLayout title={t("auth.invite.expiredTitle")}>
					<div className={styles.center}>
						<p>{t("auth.invite.expired")}</p>
						<Link
							className={styles.buttonLink}
							data-variant="secondary"
							to="/login"
						>
							{t("auth.reset.back")}
						</Link>
					</div>
				</AuthLayout>
			);
		}
		return (
			<AuthLayout title={t("auth.invite.errorTitle")}>
				<FormError message={t("errors.network")} />
				<Button onClick={() => preview.refetch()}>{t("common.retry")}</Button>
			</AuthLayout>
		);
	}

	const invitation = preview.data;
	const signedIn = me.isSuccess;
	return (
		<AuthLayout
			title={t("auth.invite.title", { workspace: invitation.workspaceName })}
			subtitle={t("auth.invite.subtitle", {
				inviter: invitation.inviterName,
				role: t(ROLE_KEY[invitation.role]),
			})}
			pageTitle={t("auth.invite.pageTitle", {
				workspace: invitation.workspaceName,
			})}
		>
			{signedIn ? (
				<JoinForm token={token} />
			) : invitation.accountExists ? (
				<div className={styles.center}>
					<p>
						{t("auth.invite.haveAccount", { email: invitation.email ?? "" })}
					</p>
					<Link
						className={styles.buttonLink}
						to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}
					>
						{t("auth.invite.signIn")}
					</Link>
				</div>
			) : (
				<>
					{instance.data ? (
						<OAuthButtons auth={instance.data.auth} invite={token} />
					) : null}
					<CreateAccountForm token={token} invitation={invitation} />
				</>
			)}
		</AuthLayout>
	);
}

function JoinForm({ token }: { token: string }) {
	const t = useT();
	const navigate = useNavigate();
	const accept = useAcceptInvitation(token);
	const form = useFormErrors();

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (accept.isPending) return;
		form.clear();
		try {
			const { workspace } = await accept.mutateAsync({});
			navigate(`/w/${workspace.slug}`, { replace: true });
		} catch (error) {
			form.failFrom(error);
		}
	}

	return (
		<form className={styles.form} onSubmit={onSubmit}>
			<FormError message={form.formError} />
			<Button
				type="submit"
				variant="primary"
				className={styles.submit}
				loading={accept.isPending}
			>
				{t("auth.invite.join")}
			</Button>
		</form>
	);
}

function CreateAccountForm({
	token,
	invitation,
}: {
	token: string;
	invitation: InvitationPreviewDTO;
}) {
	const t = useT();
	const { locale } = useLocale();
	const navigate = useNavigate();
	const accept = useAcceptInvitation(token);
	const form = useFormErrors(FIELDS);
	// An email invitation already knows the address (shown, not editable); an open link asks for it.
	const [email, setEmail] = useState(invitation.email ?? "");
	const [name, setName] = useState("");
	const [password, setPassword] = useState("");

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (accept.isPending) return;
		const values = invitation.email
			? { name, password }
			: { email, name, password };
		const result = validate(AcceptInvitationInput, values, Object.keys(values));
		if (!result.ok) return form.fail(result.errors);
		form.clear();
		try {
			const { workspace } = await accept.mutateAsync({
				...result.data,
				locale,
			});
			navigate(`/w/${workspace.slug}`, { replace: true });
		} catch (error) {
			form.failFrom(error);
		}
	}

	return (
		<>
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
						readOnly={Boolean(invitation.email)}
						onChange={(e) => setEmail(e.target.value)}
					/>
				</Field>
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
				<Field
					label={t("auth.login.password")}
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
				<Button
					type="submit"
					variant="primary"
					className={styles.submit}
					loading={accept.isPending}
				>
					{t("auth.invite.create")}
				</Button>
			</form>
			<p className={styles.links}>
				<span>
					{t("auth.invite.already")}{" "}
					<Link
						className={styles.link}
						to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}
					>
						{t("auth.login.title")}
					</Link>
				</span>
			</p>
		</>
	);
}
