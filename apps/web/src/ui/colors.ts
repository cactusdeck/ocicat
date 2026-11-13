import type { ColorName } from "@cactusdeck/pulso-shared";
import type { CSSProperties } from "react";

/** Points `--c` and `--c-soft` at a palette color, for CSS that paints with them. */
export function colorVars(color: ColorName): CSSProperties {
	return {
		"--c": `var(--color-${color})`,
		"--c-soft": `var(--color-${color}-soft)`,
	} as CSSProperties;
}
