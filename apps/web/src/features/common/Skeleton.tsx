import type { CSSProperties } from "react";
import styles from "./Skeleton.module.css";

/** A placeholder block sized like the content it stands in for. Decorative: pair it with a status. */
export function Skeleton({
	width = "100%",
	height = 14,
	round = false,
}: {
	width?: number | string;
	height?: number | string;
	round?: boolean;
}) {
	const style: CSSProperties = { width, height };
	return (
		<span
			aria-hidden="true"
			className={styles.skeleton}
			data-round={round || undefined}
			style={style}
		/>
	);
}
