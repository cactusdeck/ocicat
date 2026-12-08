import { addDays } from "@cactusdeck/pulso-shared";
import { todayISO } from "../../api/today";
import {
	makeMember,
	makeMilestone,
	makeTask,
	makeUser,
} from "../../testing/fixtures";

export const ana = makeUser();
export const gus = makeUser({
	id: "u3",
	name: "Gus Soto",
	email: "gus@example.com",
});
export const mia = makeUser({
	id: "u4",
	name: "Mia Ruiz",
	email: "mia@example.com",
});

/** The same day the app reads (its clock is the browser's). */
export const today = todayISO();
export const day = (n: number) => addDays(today, n);

/**
 * Workspace w1 with three milestones: "Beta" (due in 5 days, 3 of 4 tasks done), "Launch" (no date,
 * nothing in it) and "Pilot" (closed). Tasks 1-4 are in Beta; task 5 is in Pilot; task 6 has none.
 */
export const milestoneDb = (over: Record<string, unknown> = {}) => ({
	milestones: [
		makeMilestone({ id: "m1", name: "Beta", targetDate: day(5) }),
		makeMilestone({ id: "m2", name: "Launch" }),
		makeMilestone({
			id: "m3",
			name: "Pilot",
			targetDate: day(-20),
			closedAt: 1_700_000_000_000,
		}),
	],
	tasks: [
		makeTask({
			number: 1,
			title: "Done one",
			statusId: "p1-s4",
			estimate: 5,
			milestoneId: "m1",
		}),
		makeTask({
			number: 2,
			title: "Done two",
			statusId: "p1-s4",
			estimate: 3,
			milestoneId: "m1",
		}),
		makeTask({
			number: 3,
			title: "Done three",
			statusId: "p1-s4",
			estimate: 2,
			milestoneId: "m1",
		}),
		makeTask({
			number: 4,
			title: "Open item",
			statusId: "p1-s1",
			estimate: 10,
			milestoneId: "m1",
		}),
		makeTask({
			number: 5,
			title: "From the pilot run",
			statusId: "p1-s4",
			milestoneId: "m3",
		}),
		makeTask({ number: 6, title: "Loose task", statusId: "p1-s1" }),
	],
	...over,
});

/** A guest of p1 (they read the project, they never see milestones). */
export const asGuest = {
	users: [ana, gus],
	members: { w1: [makeMember(ana, "admin"), makeMember(gus, "guest")] },
	session: "u3",
	guestGrants: ["p1"],
	passwords: { u3: "x" },
};

/** A plain member (not an admin). */
export const asMember = {
	users: [ana, mia],
	members: { w1: [makeMember(ana, "admin"), makeMember(mia, "member")] },
	session: "u4",
	passwords: { u4: "x" },
};

export const calls = (
	db: { calls: { method: string; path: string; body: unknown }[] },
	method: string,
	prefix: string,
) => db.calls.filter((c) => c.method === method && c.path.startsWith(prefix));
