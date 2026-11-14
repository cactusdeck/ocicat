import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeMember, makeTask, makeUser } from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";
import { stubLayout } from "./dndLayout";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const TODO = "p1-s1";
const DOING = "p1-s2";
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

type Call = { path: string; body: unknown };
const searches = (db: { calls: Call[] }) =>
	db.calls.filter((c) => c.path.endsWith("/tasks/search")).length;
const taskEvent = (
	op: "updated" | "moved",
	n: number,
	actorId = "u2",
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
async function fire(rt: FakeRealtime, event: LiveEvent) {
	await act(async () => {
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		rt.event(event);
	});
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const col = (id: string) =>
	document.getElementById(`column-${id}`) as HTMLElement;
const titles = (id: string) =>
	within(col(id))
		.queryAllByRole("link")
		.map((a) => a.textContent);
const cardOf = async (title: string) =>
	(await screen.findByText(title)).closest("li") as HTMLElement;
const announced = () =>
	document.querySelector('[aria-live="assertive"]')?.textContent ?? "";

beforeEach(() => {
	localStorage.clear();
	stubLayout();
});
afterEach(() => vi.restoreAllMocks());

describe("changes of other people while you drag a card", () => {
	it("do not reorder the column until the card is let go, then show up once", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: seed(),
		});
		const card = await cardOf("Tarea 1");
		await screen.findByText("Tarea 3");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		card.focus();
		await user.keyboard(" ");
		await waitFor(() => expect(announced()).toMatch(/^Levantaste PUL-1/));
		const before = searches(db);
		// Beto puts PUL-3 on top and moves PUL-2 to Hecho while the card is in the air.
		const t3 = db.tasks.find((t) => t.id === "t3");
		const t2 = db.tasks.find((t) => t.id === "t2");
		if (t3) t3.rank = "r0000";
		if (t2) t2.statusId = DONE;
		await fire(rt, taskEvent("moved", 3));
		await fire(rt, taskEvent("moved", 2));
		await wait(500);
		expect(titles(TODO)).toEqual(["Tarea 1", "Tarea 2", "Tarea 3"]);
		expect(searches(db)).toBe(before);
		await user.keyboard("{Escape}");
		await waitFor(() => expect(titles(TODO)).toEqual(["Tarea 3", "Tarea 1"]));
		expect(titles(DONE)).toEqual(["Tarea 2"]);
	});
});

describe("changes of other people while your own move is on its way", () => {
	it("do not undo the card; they show up once the move is answered", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: seed(),
		});
		await screen.findByText("Tarea 3");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		db.latency = 700;
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-1" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "En curso · Al final" }),
		);
		await waitFor(() => expect(titles(DOING)).toEqual(["Tarea 1"]));
		const before = searches(db);
		const t3 = db.tasks.find((t) => t.id === "t3");
		if (t3) t3.rank = "r0000";
		await fire(rt, taskEvent("moved", 3));
		// The server's own announcement of this very move is held as well.
		await fire(rt, taskEvent("moved", 1, "u1"));
		await wait(400);
		expect(titles(DOING)).toEqual(["Tarea 1"]);
		expect(titles(TODO)).toEqual(["Tarea 2", "Tarea 3"]);
		expect(searches(db)).toBe(before);
		await waitFor(() => expect(titles(TODO)).toEqual(["Tarea 3", "Tarea 2"]));
		expect(titles(DOING)).toEqual(["Tarea 1"]);
	});
});

describe("a move that fails before it is sent", () => {
	it("does not keep the project held: what others did shows up", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: seed(),
		});
		await screen.findByText("Tarea 3");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-1" }),
		);
		const menuItem = await screen.findByRole("menuitem", {
			name: "En curso · Al final",
		});
		vi.spyOn(QueryClient.prototype, "cancelQueries").mockRejectedValueOnce(
			new Error("boom"),
		);
		await user.click(menuItem);
		await screen.findByText("No se pudo mover PUL-1; la devolvimos a su sitio");
		const t3 = db.tasks.find((t) => t.id === "t3");
		if (t3) t3.rank = "r0000";
		await fire(rt, taskEvent("moved", 3));
		await waitFor(() =>
			expect(titles(TODO)).toEqual(["Tarea 3", "Tarea 1", "Tarea 2"]),
		);
	});
});
