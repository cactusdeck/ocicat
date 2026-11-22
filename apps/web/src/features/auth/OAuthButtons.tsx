import type { InstanceDTO } from "@cactusdeck/pulso-shared";
import { API_BASE } from "../../api/client";
import { useLocale, useT } from "../../i18n";
import { GitHubIcon, GoogleIcon } from "../../ui/icons";
import styles from "./AuthForm.module.css";

/**
 * Sign-in through a provider or through the extension's methods is a full-page
 * redirect, so these are plain links. Only what the server offers shows.
 */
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
	if (!auth.google && !auth.github && auth.methods.length === 0) return null;
	const withQuery = (path: string) => {
		const query = new URLSearchParams();
		if (next) query.set("next", next);
		if (invite) query.set("invite", invite);
		// A new account made through the provider keeps the language of this screen.
		query.set("locale", locale);
		return `${path}?${query.toString()}`;
	};
	const href = (provider: string) =>
		withQuery(`${API_BASE}/auth/oauth/${provider}/start`);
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
				{auth.methods.map((method) => (
					<a
						key={method.id}
						className={styles.provider}
						href={withQuery(method.href)}
					>
						{method.label[locale]}
					</a>
				))}
			</div>
			<p className={styles.divider}>{t("auth.or")}</p>
		</>
	);
}
