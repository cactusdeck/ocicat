import type { CSSProperties, ReactNode } from "react";
import { useInstance, useOcicatJson } from "../../api/queries";
import { useLocale, useT } from "../../i18n";
import { BrandMark } from "../../ui";
import { useDocumentTitle } from "../common/useDocumentTitle";
import styles from "./AuthLayout.module.css";

/** What the installation publishes is a `/brand/<id>` path; anything else never reaches the style. */
const BRAND_PATH = /^\/brand\/[A-Za-z0-9-]{1,100}$/;

/**
 * The installation's sign-in image as a CSS variable, or null. Only the style sheet's 900 px
 * media query reads it, so a narrow screen never downloads it.
 */
function useLoginImageStyle(): CSSProperties | null {
	const path = useOcicatJson().data?.theme.loginImage;
	if (!path || !BRAND_PATH.test(path)) return null;
	return { "--login-image": `url("${path}")` } as CSSProperties;
}

/**
 * The page every signed-out screen shares: calm background, installation brand, one centered card.
 * With the installation's own image, wide screens show it on the left (decorative) and the card on
 * the right; without one the page is the same as ever.
 */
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
	// The line stays unless the installation's brand, an extension's, hides it.
	const showPoweredBy = useInstance().data?.branding.showPoweredBy ?? true;
	const other = locale === "es" ? "en" : "es";
	useDocumentTitle(pageTitle ?? title);
	const image = useLoginImageStyle();
	return (
		<div className={image ? `${styles.page} ${styles.withImage}` : styles.page}>
			{image ? (
				<div
					className={styles.image}
					style={image}
					aria-hidden="true"
					data-login-image=""
				/>
			) : null}
			<main className={styles.main}>
				<div className={styles.brand}>
					<BrandMark size={24} />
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
				{showPoweredBy ? (
					<p className={styles.poweredBy}>{t("auth.poweredBy")}</p>
				) : null}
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
