import { useEffect, useRef } from "react";
import { Link, useParams } from "react-router";
import { useConfirmEmailVerification } from "../../api/auth";
import { ApiError } from "../../api/client";
import { useT } from "../../i18n";
import { Button, Spinner } from "../../ui";
import { FormError } from "../common/FormError";
import { describeError } from "../common/validation";
import { NOTIFICATION_SETTINGS } from "../settings/notificationsAnchor";
import styles from "./AuthForm.module.css";
import { AuthLayout } from "./AuthLayout";

/**
 * `/verify-email/:token`: opening the link is the confirmation (it proves the address and changes
 * nothing else), so it is sent at once, without a session. Any token that cannot verify gets the
 * same answer, which names no account.
 */
export default function VerifyEmailPage() {
	const t = useT();
	const { token = "" } = useParams();
	const confirm = useConfirmEmailVerification();
	const { mutate } = confirm;
	const asked = useRef(false);

	useEffect(() => {
		// Once per page, also when React runs effects twice in development.
		if (asked.current) return;
		asked.current = true;
		mutate(token);
	}, [mutate, token]);

	if (confirm.isSuccess) {
		return (
			<AuthLayout title={t("auth.verifyEmail.doneTitle")}>
				<div className={styles.center}>
					<p>{t("auth.verifyEmail.done")}</p>
					<Link className={styles.buttonLink} to={NOTIFICATION_SETTINGS}>
						{t("auth.emailLinks.toNotifications")}
					</Link>
				</div>
			</AuthLayout>
		);
	}

	if (confirm.error instanceof ApiError && confirm.error.code === "expired") {
		return (
			<AuthLayout title={t("auth.verifyEmail.expiredTitle")}>
				<div className={styles.center}>
					<p>{t("auth.verifyEmail.expired")}</p>
					<Link className={styles.buttonLink} to="/settings/profile">
						{t("auth.verifyEmail.toProfile")}
					</Link>
				</div>
			</AuthLayout>
		);
	}

	if (confirm.isError) {
		return (
			<AuthLayout title={t("auth.verifyEmail.errorTitle")}>
				<div className={styles.form}>
					<FormError message={describeError(confirm.error).form} />
					<Button variant="primary" onClick={() => mutate(token)}>
						{t("common.retry")}
					</Button>
				</div>
			</AuthLayout>
		);
	}

	return (
		<AuthLayout title={t("auth.verifyEmail.checking")}>
			<div className={styles.center} aria-busy="true">
				<Spinner size={20} />
			</div>
		</AuthLayout>
	);
}
