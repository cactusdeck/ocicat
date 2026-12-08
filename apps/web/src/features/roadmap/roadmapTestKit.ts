import {
	makeMilestone,
	makeProject,
	makeStatuses,
	makeTask,
} from "../../testing/fixtures";
import { asGuest } from "../milestones/milestoneTestKit";

export { asGuest };

/**
 * Workspace w1, project PUL: epic PUL-1 "Launch" (3 to 28 June, 2 of 5 tasks done: 40 %),
 * PUL-2 "No dates yet", PUL-3 "Platform" (3 years). Milestones "Beta" (20 June, 1 of 4 done:
 * 25 %) and "No date" (none).
 */
export const roadmapDb = (over: Record<string, unknown> = {}) => {
	const child = (n: number, statusId: string, extra = {}) =>
		makeTask({ number: n, title: `Child ${n}`, statusId, ...extra });
	return {
		milestones: [
			makeMilestone({ id: "m1", name: "Beta", targetDate: "2026-06-20" }),
			makeMilestone({ id: "m2", name: "No date" }),
		],
		tasks: [
			makeTask({
				number: 1,
				title: "Launch",
				type: "epic",
				startDate: "2026-06-03",
				dueDate: "2026-06-28",
			}),
			makeTask({ number: 2, title: "No dates yet", type: "epic" }),
			makeTask({
				number: 3,
				title: "Platform",
				type: "epic",
				startDate: "2025-01-01",
				dueDate: "2028-01-01",
			}),
			child(4, "p1-s4", { epicId: "t1" }),
			child(5, "p1-s4", { epicId: "t1" }),
			child(6, "p1-s1", { epicId: "t1" }),
			child(7, "p1-s1", { epicId: "t1" }),
			child(8, "p1-s2", { epicId: "t1" }),
			child(9, "p1-s4", { milestoneId: "m1" }),
			child(10, "p1-s1", { milestoneId: "m1" }),
			child(11, "p1-s1", { milestoneId: "m1" }),
			child(12, "p1-s1", { milestoneId: "m1" }),
		],
		...over,
	};
};

/** Forty projects, each with one dated epic. */
export const manyProjectsDb = () => {
	const projects = Array.from({ length: 40 }, (_, i) =>
		makeProject({
			id: `q${i}`,
			key: `PR${i}`,
			name: `Project ${String(i).padStart(2, "0")}`,
		}),
	);
	return {
		projects,
		statuses: projects.flatMap((p) => makeStatuses(p.id)),
		tasks: projects.map((p, i) =>
			makeTask({
				id: `e${i}`,
				ref: `${p.key}-1`,
				number: 1,
				projectId: p.id,
				statusId: `${p.id}-s1`,
				title: `Epic ${i}`,
				type: "epic",
				startDate: "2026-06-01",
				dueDate: "2026-07-01",
			}),
		),
	};
};
