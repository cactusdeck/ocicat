import { useT } from "../i18n";
import styles from "./Spinner.module.css";

export interface SpinnerProps {
	size?: number;
	/** Hides it from assistive tech when the surrounding control already says it is busy. */
	decorative?: boolean;
}

export function Spinner({ size = 16, decorative = false }: SpinnerProps) {
	const t = useT();
	const a11y = decorative
		? ({ "aria-hidden": true } as const)
		: ({ role: "status", "aria-label": t("ui.spinner.label") } as const);
	return (
		<span className={styles.wrap} {...a11y}>
			{decorative ? null : (
				<span className={styles.srOnly}>{t("ui.spinner.label")}</span>
			)}
			<svg
				className={styles.spinner}
				width={size}
				height={size}
				viewBox="0 0 16 16"
				fill="none"
				aria-hidden="true"
				focusable="false"
			>
				<circle className={styles.track} cx="8" cy="8" r="6" strokeWidth="2" />
				<path
					className={styles.arc}
					d="M8 2a6 6 0 0 1 6 6"
					strokeWidth="2"
					strokeLinecap="round"
				/>
			</svg>
		</span>
	);
}
