import type { ProjectBackgroundDTO } from "@cactusdeck/pulso-shared";
import type { CSSProperties } from "react";

/** A string as a CSS `url("…")`: quotes, backslashes and line breaks escaped, so it cannot end early. */
function cssUrl(url: string): string {
	const safe = url.replace(
		/["\\\n\r\f]/g,
		(c) => `\\${c.charCodeAt(0).toString(16)} `,
	);
	return `url("${safe}")`;
}

/**
 * What `.backdrop` (Board.module.css) paints under its scrim: a palette color by its token, or the
 * project's image from its private url (same origin, so the CSP's `img-src 'self'` lets it in).
 */
export function backdropVars(background: ProjectBackgroundDTO): CSSProperties {
	return {
		"--board-bg":
			background.kind === "color"
				? `var(--color-${background.color})`
				: `${cssUrl(background.url)} center / cover no-repeat`,
	} as CSSProperties;
}
