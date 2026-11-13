import type { ReactNode } from "react";
import { useLocale, useT } from "../../i18n";
import { Wordmark } from "../../ui";
import { useDocumentTitle } from "../common/useDocumentTitle";
import styles from "./AuthLayout.module.css";

/** The page every signed-out screen shares: calm background, wordmark, one centered card. */
export function AuthLayout({
	title,
	subtitle,
	pageTitle,
	children,
}: {
	title: string;
	subtitle?: string | undefined;
	/** Browser tab title; defaults to the heading. */
	pageTitle?: string;
	children: ReactNode;
}) {
	const t = useT();
	const { locale, setLocale } = useLocale();
	const other = locale === "es" ? "en" : "es";
	useDocumentTitle(pageTitle ?? title);
	return (
		<div className={styles.page}>
			<main className={styles.main}>
				<div className={styles.brand}>
					<Wordmark size={24} />
				</div>
				<div className={styles.card}>
					<header className={styles.header}>
						<h1 className={styles.title}>{title}</h1>
						{subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
					</header>
					{children}
				</div>
			</main>
			<footer className={styles.footer}>
				<button
					type="button"
					className={styles.locale}
					lang={other}
					onClick={() => {
						setLocale(other).catch(() => {});
					}}
				>
					{t(other === "es" ? "locale.es" : "locale.en")}
				</button>
			</footer>
		</div>
	);
}
