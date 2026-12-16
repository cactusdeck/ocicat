import type { ColorName, StatusCategory } from "@ocicat/shared";
import type { MessageKey } from "../../../i18n";

/** The categories in board order: each one's statuses stay together, in this order. */
export const CATEGORIES = ["unstarted", "started", "done", "canceled"] as const;

/** The color a new status of each category starts with. */
export const DEFAULT_COLOR: Record<StatusCategory, ColorName> = {
	unstarted: "gray",
	started: "amber",
	done: "green",
	canceled: "gray",
};

/** The name of a category ("Sin empezar", "En curso"…). */
export const categoryKey = (c: StatusCategory): MessageKey =>
	`statuses.category.${c}` as MessageKey;
