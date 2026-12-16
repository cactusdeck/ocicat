import type { ReactNode } from "react";
import { Button } from "../../ui";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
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

/**
 * Back, today and forward as one joined piece: arrows for the steps (named for screen readers),
 * the word for today. Drawn unlike the choices beside it, so the two never read as one row.
 */
export function Stepper({
	label,
	prevLabel,
	todayLabel,
	nextLabel,
	onPrev,
	onToday,
	onNext,
}: {
	label: string;
	prevLabel: string;
	todayLabel: string;
	nextLabel: string;
	onPrev(): void;
	onToday(): void;
	onNext(): void;
}) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a row of buttons; a fieldset would bring its own box
		<div role="group" aria-label={label} className={styles.stepper}>
			<Button
				size="sm"
				aria-label={prevLabel}
				title={prevLabel}
				onClick={onPrev}
			>
				<ChevronLeftIcon />
			</Button>
			<Button size="sm" onClick={onToday}>
				{todayLabel}
			</Button>
			<Button
				size="sm"
				aria-label={nextLabel}
				title={nextLabel}
				onClick={onNext}
			>
				<ChevronRightIcon />
			</Button>
		</div>
	);
}
