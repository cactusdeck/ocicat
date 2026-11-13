import { useState } from "react";
import styles from "./Avatar.module.css";

export interface AvatarProps {
	name: string;
	src?: string | null;
	size?: "sm" | "md" | "lg";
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

export function Avatar({ name, src, size = "md" }: AvatarProps) {
	// Remember which src failed, so a new src gets a fresh try.
	const [failedSrc, setFailedSrc] = useState<string | null>(null);
	const failed = src != null && failedSrc === src;
	return (
		<span
			role="img"
			aria-label={name}
			className={styles.avatar}
			data-size={size}
			data-hue={hueOf(name)}
		>
			{src && !failed ? (
				<img
					src={src}
					alt=""
					className={styles.image}
					onError={() => setFailedSrc(src)}
				/>
			) : (
				<span aria-hidden="true">{initialsOf(name)}</span>
			)}
		</span>
	);
}
