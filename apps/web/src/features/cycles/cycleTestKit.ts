import { addDays } from "@cactusdeck/pulso-shared";
import { todayISO } from "../../api/today";
import {
	makeCycle,
	makeMember,
	makeTask,
	makeUser,
} from "../../testing/fixtures";

export const ana = makeUser();
export const gus = makeUser({
	id: "u3",
	name: "Gus Soto",
	email: "gus@example.com",
});

/** The same day the app asks the server about (its clock is the browser's). */
export const today = todayISO();
export const day = (n: number) => addDays(today, n);

/** Project p1 with cycles on and Ciclo 1 closed, Ciclo 2 running, Ciclo 3 next. */
export const cycleDb = (over: Record<string, unknown> = {}) => ({
	cycleSettings: { p1: { cyclesEnabled: true, cycleWeeks: 2 } },
	cycles: [
		makeCycle({
			number: 1,
			startDate: day(-28),
			endDate: day(-15),
			closedAt: 1_700_000_000_000,
			summary: {
				done: 5,
				canceled: 1,
				carried: 2,
				points: { done: 12, total: 20 },
			},
		}),
		makeCycle({ number: 2, startDate: day(-3), endDate: day(10) }),
		makeCycle({ number: 3, startDate: day(11), endDate: day(24) }),
	],
	// Ciclo 2: 3 done (10 points), 1 started (4), 1 unstarted (6) = 60 %.
	tasks: [
		makeTask({
			number: 1,
			title: "Hecha uno",
			statusId: "p1-s4",
			estimate: 5,
			cycleId: "cy2",
		}),
		makeTask({
			number: 2,
			title: "Hecha dos",
			statusId: "p1-s4",
			estimate: 3,
			cycleId: "cy2",
		}),
		makeTask({
			number: 3,
			title: "Hecha tres",
			statusId: "p1-s4",
			estimate: 2,
			cycleId: "cy2",
		}),
		makeTask({
			number: 4,
			title: "En marcha",
			statusId: "p1-s2",
			estimate: 4,
			cycleId: "cy2",
		}),
		makeTask({
			number: 5,
			title: "Pendiente",
			statusId: "p1-s1",
			estimate: 6,
			cycleId: "cy2",
		}),
		makeTask({
			number: 6,
			title: "Para después",
			statusId: "p1-s1",
			cycleId: "cy3",
		}),
		makeTask({ number: 7, title: "Tarea sin ciclo", statusId: "p1-s1" }),
	],
	...over,
});

/** A guest of p1 (they can read the project, not change it). */
export const asGuest = {
	users: [ana, gus],
	members: { w1: [makeMember(ana, "admin"), makeMember(gus, "guest")] },
	session: "u3",
	guestGrants: ["p1"],
	passwords: { u3: "x" },
};

export const calls = (
	db: { calls: { method: string; path: string; body: unknown }[] },
	method: string,
	prefix: string,
) => db.calls.filter((c) => c.method === method && c.path.startsWith(prefix));
