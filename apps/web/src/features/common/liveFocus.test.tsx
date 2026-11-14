import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeMember, makeTask, makeUser } from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const TODO = "p1-s1";
const DONE = "p1-s4";
const seed = () => ({
	users: [ana, beto],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
	tasks: [
		makeTask({ number: 1, statusId: TODO }),
		makeTask({ number: 2, statusId: TODO }),
		makeTask({ number: 3, statusId: TODO }),
	],
});
type Seeded = { tasks: ReturnType<typeof makeTask>[] };

const event = (
	op: "moved" | "updated" | "deleted",
	n: number,
	actorId: string | null = "u2",
): LiveEvent => ({
	type: "task",
	op,
	workspaceId: "w1",
	projectId: "p1",
	taskId: `t${n}`,
	ref: `PUL-${n}`,
	actorId,
	at: Date.now(),
});
async function fire(rt: FakeRealtime, e: LiveEvent) {
	await act(async () => {
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		rt.event(e);
	});
}
const said = () => document.getElementById("pulso-live")?.textContent ?? "";
const link = (title: string) =>
	screen.getByRole("link", { name: title }) as HTMLElement;
const moveTo = (db: Seeded, n: number, statusId: string) => {
	const task = db.tasks.find((t) => t.id === `t${n}`);
	if (task) task.statusId = statusId;
};

beforeEach(() => localStorage.clear());
afterEach(() => {
	document.getElementById("pulso-live")?.remove();
	vi.restoreAllMocks();
});

describe("the row you are on is moved away by someone else", () => {
	it("passes the focus to the next row and says where it went and who did it", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("link", { name: "Tarea 3" });
		link("Tarea 2").focus();
		moveTo(db as Seeded, 2, DONE);
		await fire(rt, event("moved", 2));
		await waitFor(() => expect(link("Tarea 3")).toHaveFocus());
		await waitFor(() =>
			expect(said()).toBe("PUL-2 se movió a Hecho (Beto Ruiz)"),
		);
	});

	it("goes to the previous row when it was the last, and says it was deleted when it is gone", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("link", { name: "Tarea 3" });
		link("Tarea 3").focus();
		(db as Seeded).tasks = (db as Seeded).tasks.filter((t) => t.id !== "t3");
		await fire(rt, event("deleted", 3));
		await waitFor(() => expect(link("Tarea 2")).toHaveFocus());
		await waitFor(() => expect(said()).toBe("PUL-3 se borró (Beto Ruiz)"));
	});

	it("leaves a person who is somewhere else alone, and says nothing", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("link", { name: "Tarea 3" });
		link("Tarea 1").focus();
		moveTo(db as Seeded, 2, DONE);
		await fire(rt, event("moved", 2));
		await waitFor(() =>
			expect(
				within(
					document.getElementById("column-p1-s4") ??
						(screen.getByRole("main") as HTMLElement),
				).getByText("Tarea 2"),
			).toBeInTheDocument(),
		);
		expect(link("Tarea 1")).toHaveFocus();
		expect(said()).toBe("");
	});

	it("lets go when the person blurs the row themselves before the change shows", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("link", { name: "Tarea 3" });
		link("Tarea 2").focus();
		moveTo(db as Seeded, 2, DONE);
		await fire(rt, event("moved", 2));
		// The person clicks on an empty spot: the focus is on the page, by their own hand.
		await user.click(document.body);
		(document.activeElement as HTMLElement | null)?.blur();
		await waitFor(() =>
			expect(screen.queryByRole("link", { name: "Tarea 2" })).not.toBeNull(),
		);
		await new Promise((r) => setTimeout(r, 800));
		expect(document.activeElement).toBe(document.body);
		expect(said()).toBe("");
	});

	it("does not talk over your own move: the menu move keeps its own announcement", async () => {
		const rt = installRealtime();
		const { user } = await renderApp("/w/acme/p/PUL/board", { db: seed() });
		await screen.findByText("Tarea 3");
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-1" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Hecho · Al final" }),
		);
		await waitFor(() => expect(said()).toBe("PUL-1 se movió a Hecho"));
		await fire(rt, event("moved", 1, "u1"));
		await new Promise((r) => setTimeout(r, 500));
		expect(said()).toBe("PUL-1 se movió a Hecho");
	});
});

describe("the card you are on is moved away by someone else", () => {
	it("passes the focus to the next card of the column and says what happened", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/board", { db: seed() });
		await screen.findByText("Tarea 3");
		const card = (await screen.findByText("Tarea 2")).closest(
			"li",
		) as HTMLElement;
		card.focus();
		expect(card).toHaveFocus();
		moveTo(db as Seeded, 2, DONE);
		await fire(rt, event("moved", 2));
		await waitFor(() =>
			expect(
				screen.getByText("Tarea 3").closest("li") as HTMLElement,
			).toHaveFocus(),
		);
		await waitFor(() =>
			expect(said()).toBe("PUL-2 se movió a Hecho (Beto Ruiz)"),
		);
	});
});
