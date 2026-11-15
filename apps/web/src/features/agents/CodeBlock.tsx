import { useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import styles from "./Agents.module.css";

/** A block of text to paste somewhere else, with its own copy button. */
export function CodeBlock({
	text,
	copyLabel,
}: {
	text: string;
	/** Names the button for assistive technology ("Copiar comando"). */
	copyLabel: string;
}) {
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
			<pre className={styles.pre}>
				<code>{text}</code>
			</pre>
			<Button size="sm" variant="secondary" onClick={copy}>
				{copyLabel}
			</Button>
		</div>
	);
}
