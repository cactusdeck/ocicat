import { useT } from "../i18n";
import styles from "./Wordmark.module.css";

/** The Pulso mark: a rounded tile with a pulse line, then the name, in the accent color. */
export function Wordmark({ size = 20 }: { size?: number }) {
	const t = useT();
	return (
		<span className={styles.wordmark} style={{ fontSize: size }}>
			<svg
				width="1.2em"
				height="1.2em"
				viewBox="0 0 24 24"
				fill="none"
				aria-hidden="true"
				focusable="false"
			>
				<rect width="24" height="24" rx="7" fill="currentColor" />
				<path
					d="M4.5 12.5h3.4l2.1-5.5 3.8 10 2.1-4.5h3.6"
					stroke="var(--accent-contrast)"
					strokeWidth="1.8"
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			</svg>
			<span data-wordmark-text>{t("app.name")}</span>
		</span>
	);
}
