import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTask } from "../../testing/fixtures";
import { renderApp } from "../../testing/render";
import { server } from "../../testing/server";
import { stubLayout } from "./dndLayout";
import type { TaskCardProps } from "./TaskCard";

// How many cards draw again between a move and its card showing in the new place. Each card costs
// a fraction of a millisecond; on a board of 400 cards a move that draws them all again misses its
// 100 ms (check:perf, plan 03 of E2, task 10). Only the moved card may draw again: the server's
// answer is held back, so what is counted is what the person waits for.
const renders = vi.hoisted(() => ({ count: 0 }));
vi.mock("./TaskCard", async (importOriginal) => {
	const original = await importOriginal<typeof import("./TaskCard")>();
	const { memo } = await import("react");
	// The card as drawn (inside its `memo`, when it has one), counted each time it runs.
	type Card = (props: TaskCardProps) => ReactNode;
	const wrapped = original.TaskCard as unknown as {
		type?: Card;
		compare?: (a: TaskCardProps, b: TaskCardProps) => boolean;
	};
	const draw = wrapped.type ?? (original.TaskCard as unknown as Card);
	const counted: Card = (props) => {
		renders.count++;
		return draw(props);
	};
	return {
		...original,
		TaskCard: wrapped.type ? memo(counted, wrapped.compare) : counted,
	};
});

const TODO = "p1-s1";
const DOING = "p1-s2";
const CARDS = 30;
const tasks = (): TaskSummaryDTO[] =>
	Array.from({ length: CARDS }, (_, i) =>
		makeTask({
			number: i + 1,
			statusId: i % 2 === 0 ? TODO : DOING,
			assigneeIds: [i % 3 === 0 ? "u2" : "u1"],
			title: `Tarjeta ${i + 1}`,
		}),
	);
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

/** Holds every move and edit until the returned function is called (then the fake server answers). */
function holdWrites() {
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const wait = async () => {
		await gate;
	};
	server.use(
		http.post("/api/v1/tasks/:id/move", wait),
		http.patch("/api/v1/tasks/:id", wait),
	);
	return release;
}

const placed = (taskId: string, where: string) =>
	document.querySelector(`${where} [data-task-id="${taskId}"]`) !== null;

beforeEach(() => {
	localStorage.clear();
	stubLayout();
});
afterEach(() => vi.restoreAllMocks());

describe("a move draws again only the card it moves", () => {
	it("on the board: Mover → another column", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await screen.findByText(`Tarjeta ${CARDS}`);
		await settle();
		await user.click(screen.getByRole("button", { name: "Mover PUL-1" }));
		const item = await screen.findByRole("menuitem", {
			name: "En curso · Al principio",
		});
		const release = holdWrites();
		renders.count = 0;
		await user.click(item);
		await waitFor(() => expect(placed("t1", `#column-${DOING}`)).toBe(true));
		const drawn = renders.count;
		release();
		expect(drawn).toBeGreaterThan(0);
		expect(drawn).toBeLessThan(CARDS / 3);
	});

	it("on the board with lanes: Mover a carril… → another person", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: { tasks: tasks() },
		});
		await screen.findByText(`Tarjeta ${CARDS}`);
		await settle();
		const beto = (
			screen
				.getByRole("heading", { level: 3, name: /^Beto Ruiz/ })
				.closest("[data-lane]") as HTMLElement
		).id;
		await user.click(screen.getByRole("button", { name: "Mover PUL-2" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Mover a carril…" }),
		);
		const choice = within(await screen.findByRole("dialog")).getByRole(
			"button",
			{ name: "Beto Ruiz" },
		);
		const release = holdWrites();
		renders.count = 0;
		await user.click(choice);
		await waitFor(() => expect(placed("t2", `#${beto}`)).toBe(true));
		const drawn = renders.count;
		release();
		expect(drawn).toBeGreaterThan(0);
		expect(drawn).toBeLessThan(CARDS / 3);
	});
});
