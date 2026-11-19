import { Link, useParams } from "react-router";
import { useUnsubscribe } from "../../api/auth";
import { ApiError } from "../../api/client";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { FormError } from "../common/FormError";
import { describeError } from "../common/validation";
import { NOTIFICATION_SETTINGS } from "../settings/notificationsAnchor";
import styles from "./AuthForm.module.css";
import { AuthLayout } from "./AuthLayout";

/**
 * `/unsubscribe/:token`, where a mail's "Dejar de recibir estos correos" leads. Opening the page
 * turns nothing off (mail scanners open every link); the button sends the POST, and the answer
 * names what was turned off. Any token that cannot do it gets the same answer, naming no account.
 */
export default function UnsubscribePage() {
	const t = useT();
	const { token = "" } = useParams();
	const unsubscribe = useUnsubscribe();

	const toSettings = (
		<Link className={styles.buttonLink} to={NOTIFICATION_SETTINGS}>
			{t("auth.emailLinks.toNotifications")}
		</Link>
	);

	if (unsubscribe.data) {
		const { what } = unsubscribe.data;
		return (
			<AuthLayout title={t("auth.unsubscribe.doneTitle")}>
				<div className={styles.center}>
					{what === "digest" ? (
						<p>{t("auth.unsubscribe.doneDigest")}</p>
					) : what.length === 0 ? (
						<p>{t("auth.unsubscribe.doneNone")}</p>
					) : (
						<>
							<p>{t("auth.unsubscribe.doneKinds")}</p>
							<ul className={styles.list}>
								{what.map((kind) => (
									<li key={kind}>{t(`notify.kind.${kind}`)}</li>
								))}
							</ul>
						</>
					)}
					{toSettings}
				</div>
			</AuthLayout>
		);
	}

	if (
		unsubscribe.error instanceof ApiError &&
		unsubscribe.error.code === "expired"
	) {
		return (
			<AuthLayout title={t("auth.unsubscribe.expiredTitle")}>
				<div className={styles.center}>
					<p>{t("auth.unsubscribe.expired")}</p>
					{toSettings}
				</div>
			</AuthLayout>
		);
	}

	return (
		<AuthLayout
			title={t("auth.unsubscribe.title")}
			subtitle={t("auth.unsubscribe.subtitle")}
		>
			<div className={styles.form}>
				<FormError
					message={
						unsubscribe.isError ? describeError(unsubscribe.error).form : null
					}
				/>
				<Button
					variant="primary"
					className={styles.submit}
					loading={unsubscribe.isPending}
					onClick={() => {
						if (!unsubscribe.isPending) unsubscribe.mutate(token);
					}}
				>
					{t("auth.unsubscribe.submit")}
				</Button>
			</div>
		</AuthLayout>
	);
}
