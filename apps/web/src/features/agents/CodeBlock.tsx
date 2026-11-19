import { type RefObject, useEffect, useRef } from "react";
import { useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import styles from "./Agents.module.css";

/** A block of text to paste somewhere else, with its own copy button. */
export function CodeBlock({
	text,
	copyLabel,
	focusCopy = false,
	copyRef,
}: {
	text: string;
	/** Names the button for assistive technology ("Copiar comando"). */
	copyLabel: string;
	/** Moves the focus to the copy button when the block appears (a secret just shown). */
	focusCopy?: boolean;
	/** The copy button, for a caller that hands focus to it later (a dialog returning focus). */
	copyRef?: RefObject<HTMLButtonElement | null>;
}) {
	const own = useRef<HTMLButtonElement>(null);
	const button = copyRef ?? own;
	useEffect(() => {
		if (focusCopy) button.current?.focus();
	}, [focusCopy, button]);
	const t = useT();
	const toast = useToast();
	async function copy() {
		try {
			await navigator.clipboard.writeText(text);
			toast.show({ title: t("live.copied"), tone: "success" });
		} catch {
			toast.show({ title: t("live.copyManual"), tone: "info" });
		}
	}
	return (
		<div className={styles.code}>
			{/* On a phone a long line scrolls sideways inside the box: the keyboard must reach it. */}
			{/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box must be focusable for keyboard users */}
			<pre className={styles.pre} tabIndex={0}>
				<code>{text}</code>
			</pre>
			<Button ref={button} size="sm" variant="secondary" onClick={copy}>
				{copyLabel}
			</Button>
		</div>
	);
}
