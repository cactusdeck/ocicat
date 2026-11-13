import type { PersonDTO } from "@cactusdeck/pulso-shared";
import { useMemo } from "react";
import styles from "./MarkdownView.module.css";
import { renderMarkdown } from "./markdown";

/** A Markdown text as safe HTML (see `renderMarkdown`); mentions show the names of `people`. */
export function MarkdownView({
	source,
	people,
}: {
	source: string;
	people: ReadonlyMap<string, PersonDTO>;
}) {
	const html = useMemo(
		() =>
			renderMarkdown(source, {
				personName: (id) => people.get(id)?.name ?? null,
			}),
		[source, people],
	);
	return (
		// biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by renderMarkdown (raw HTML is escaped, then DOMPurify)
		<div className={styles.md} dangerouslySetInnerHTML={{ __html: html }} />
	);
}
