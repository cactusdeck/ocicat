import { daysBetween, type MilestoneDTO } from "@cactusdeck/pulso-shared";
import type { t as translate } from "../../i18n";

type Translate = typeof translate;

/** The milestones a task can be put in: the ones that are not closed (the server lists them by date). */
export const openMilestones = (milestones: readonly MilestoneDTO[]) =>
	milestones.filter((m) => m.closedAt === null);

/** Every task the person can read in the milestone, whatever its category: what stays behind when it is deleted. */
export const taskCount = (milestone: Pick<MilestoneDTO, "progress">) =>
	Object.values(milestone.progress.tasks).reduce((sum, n) => sum + n, 0);

/** How the target date stands against `today`: "Vence en 5 días", "Venció hace 2 días"; null without a date. */
export function dueNote(
	milestone: Pick<MilestoneDTO, "targetDate">,
	today: string,
	t: Translate,
): string | null {
	if (milestone.targetDate === null) return null;
	const days = daysBetween(today, milestone.targetDate);
	if (days === 0) return t("milestones.due.today");
	if (days === 1) return t("milestones.due.tomorrow");
	if (days > 1) return t("milestones.due.in", { count: days });
	return days === -1
		? t("milestones.due.yesterday")
		: t("milestones.due.ago", { count: -days });
}

/** An open milestone whose target date has passed. */
export const isLate = (
	milestone: Pick<MilestoneDTO, "targetDate" | "closedAt">,
	today: string,
) =>
	milestone.closedAt === null &&
	milestone.targetDate !== null &&
	milestone.targetDate < today;
