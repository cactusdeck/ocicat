import type { InstanceDTO } from "@cactusdeck/pulso-shared";
import { API_BASE } from "../../api/client";
import { useLocale, useT } from "../../i18n";
import { GitHubIcon, GoogleIcon } from "../../ui/icons";
import styles from "./AuthForm.module.css";

/** Provider sign-in is a full-page redirect, so these are plain links. Only configured providers show. */
export function OAuthButtons({
	auth,
	next,
	invite,
}: {
	auth: InstanceDTO["auth"];
	next?: string | null;
	invite?: string;
}) {
	const t = useT();
	const { locale } = useLocale();
	if (!auth.google && !auth.github) return null;
	const href = (provider: string) => {
		const query = new URLSearchParams();
		if (next) query.set("next", next);
		if (invite) query.set("invite", invite);
		// A new account made through the provider keeps the language of this screen.
		query.set("locale", locale);
		const qs = query.toString();
		return `${API_BASE}/auth/oauth/${provider}/start${qs ? `?${qs}` : ""}`;
	};
	return (
		<>
			<div className={styles.providers}>
				{auth.google ? (
					<a className={styles.provider} href={href("google")}>
						<GoogleIcon />
						{t("auth.oauth.google")}
					</a>
				) : null}
				{auth.github ? (
					<a className={styles.provider} href={href("github")}>
						<GitHubIcon />
						{t("auth.oauth.github")}
					</a>
				) : null}
			</div>
			<p className={styles.divider}>{t("auth.or")}</p>
		</>
	);
}
