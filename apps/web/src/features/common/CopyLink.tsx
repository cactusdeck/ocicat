import { useRef } from "react";
import { useT } from "../../i18n";
import { Button, Input, useToast } from "../../ui";
import styles from "./CopyLink.module.css";

/** A link to copy: read-only field plus a button. Without clipboard access the text is selected. */
export function CopyLink({ url, label }: { url: string; label: string }) {
	const t = useT();
	const toast = useToast();
	const input = useRef<HTMLInputElement>(null);

	async function copy() {
		const field = input.current;
		try {
			await navigator.clipboard.writeText(url);
			toast.show({ title: t("copy.done"), tone: "success" });
			return;
		} catch {
			// no clipboard permission or not a secure context: fall back below
		}
		field?.focus();
		field?.select();
		let copied = false;
		try {
			copied = document.execCommand("copy");
		} catch {
			// the selection is still there for a manual copy
		}
		toast.show(
			copied
				? { title: t("copy.done"), tone: "success" }
				: { title: t("copy.manual"), tone: "info" },
		);
	}

	return (
		<div className={styles.row}>
			<Input
				ref={input}
				readOnly
				value={url}
				aria-label={label}
				onFocus={(event) => event.currentTarget.select()}
				className={styles.input}
			/>
			<Button variant="secondary" onClick={copy}>
				{t("copy.button")}
			</Button>
		</div>
	);
}
