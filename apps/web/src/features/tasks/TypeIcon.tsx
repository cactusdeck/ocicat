import type { TaskType } from "@cactusdeck/pulso-shared";
import { BoltIcon, BookmarkIcon, BugIcon, SquareIcon } from "../../ui/icons";
import styles from "./Tasks.module.css";

const GLYPHS = {
	task: SquareIcon,
	story: BookmarkIcon,
	bug: BugIcon,
	epic: BoltIcon,
} as const;

/** The icon of a task type, in the color that tells it apart. Decorative: the caller names it. */
export function TypeIcon({
	type,
	size = 14,
}: {
	type: TaskType;
	size?: number;
}) {
	const Glyph = GLYPHS[type];
	return <Glyph size={size} className={styles.typeIcon} data-type={type} />;
}
