import {
	DEFAULT_PRIORITY_APPEARANCE,
	type Priority,
} from "@cactusdeck/pulso-shared";
import type { CSSProperties } from "react";
import { usePulsoJson } from "../api/queries";
import { PRIORITY_ICON_COMPONENTS } from "./icons";
import styles from "./PriorityIcon.module.css";

/**
 * A priority's icon, as the installation drew it: the icon and palette color its theme gives the
 * priority (the secondary text color when it gives none). Decorative: the caller names it.
 */
export function PriorityIcon({
	priority,
	size = 16,
}: {
	priority: Priority;
	size?: number;
}) {
	const appearance =
		usePulsoJson().data?.theme.priorities[priority] ??
		DEFAULT_PRIORITY_APPEARANCE[priority];
	const Glyph = PRIORITY_ICON_COMPONENTS[appearance.icon];
	return (
		<Glyph
			size={size}
			className={styles.icon}
			style={
				appearance.color
					? ({
							"--priority-color": `var(--color-${appearance.color})`,
						} as CSSProperties)
					: undefined
			}
		/>
	);
}
