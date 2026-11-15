import type { ColorName } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useT } from "../i18n";
import styles from "./Avatar.module.css";
import { colorVars } from "./colors";
import { BotIcon } from "./icons";

export interface AvatarProps {
	name: string;
	src?: string | null;
	size?: "sm" | "md" | "lg";
	/** The name is already shown next to the avatar (or in the control's own name). */
	decorative?: boolean;
	/** An agent member: a bot icon in its colour instead of a picture or initials. */
	agent?: boolean;
	color?: ColorName | null | undefined;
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
	agent = false,
	color,
}: AvatarProps) {
	const t = useT();
	// Remember which src failed, so a new src gets a fresh try.
	const [failedSrc, setFailedSrc] = useState<string | null>(null);
	const failed = src != null && failedSrc === src;
	const a11y = decorative
		? ({ "aria-hidden": true } as const)
		: ({ role: "img", "aria-label": name } as const);
	if (agent)
		return (
			<span
				// An agent is heard, not only seen: "Agente" before the name next to it.
				role="img"
				aria-label={
					decorative
						? t("ui.avatar.agent")
						: t("ui.avatar.agentNamed", { name })
				}
				className={styles.avatar}
				data-size={size}
				data-agent=""
				style={colorVars(color ?? "green")}
			>
				<BotIcon size={size === "sm" ? 12 : size === "lg" ? 22 : 16} />
			</span>
		);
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
