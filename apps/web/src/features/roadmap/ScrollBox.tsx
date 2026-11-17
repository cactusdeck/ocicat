import type { ReactNode } from "react";
import styles from "./Roadmap.module.css";

/**
 * The box a wide roadmap scrolls in, so the page itself never scrolls sideways. It is a labelled
 * region and takes the focus, or the keyboard could not move it.
 */
export function ScrollBox({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a div that scrolls; a <section> would still need the tabindex below
		<div
			role="region"
			aria-label={label}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box must be focusable for keyboard users
			tabIndex={0}
			className={styles.scroller}
		>
			{children}
		</div>
	);
}

/** A set of toggle buttons that belong together, named for screen readers. */
export function ButtonGroup({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a row of buttons; a fieldset would bring its own box
		<div role="group" aria-label={label} className={styles.group}>
			{children}
		</div>
	);
}
