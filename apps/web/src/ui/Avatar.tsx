import { useState } from "react";
import styles from "./Avatar.module.css";

export interface AvatarProps {
	name: string;
	src?: string | null;
	size?: "sm" | "md" | "lg";
	/** The name is already shown next to the avatar (or in the control's own name). */
	decorative?: boolean;
}

const HUES = 8;

function hueOf(name: string): number {
	let h = 0;
	for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
	return h % HUES;
}

function initialsOf(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	const letters = [words[0], words[1]].map((w) => (w ? [...w][0] : ""));
	return letters.join("").toUpperCase();
}

export function Avatar({
	name,
	src,
	size = "md",
	decorative = false,
}: AvatarProps) {
	// Remember which src failed, so a new src gets a fresh try.
	const [failedSrc, setFailedSrc] = useState<string | null>(null);
	const failed = src != null && failedSrc === src;
	const a11y = decorative
		? ({ "aria-hidden": true } as const)
		: ({ role: "img", "aria-label": name } as const);
	return (
		<span
			{...a11y}
			className={styles.avatar}
			data-size={size}
			data-hue={hueOf(name)}
			// Decorative initials are painted by CSS so they are not read as the control's text.
			data-initials={
				decorative && !(src && !failed) ? initialsOf(name) : undefined
			}
		>
			{src && !failed ? (
				<img
					src={src}
					alt=""
					className={styles.image}
					onError={() => setFailedSrc(src)}
				/>
			) : decorative ? null : (
				<span aria-hidden="true">{initialsOf(name)}</span>
			)}
		</span>
	);
}
