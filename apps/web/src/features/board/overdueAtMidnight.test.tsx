import { act, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTask } from "../../testing/fixtures";
import { renderApp } from "../../testing/render";
import { stubLayout } from "./dndLayout";

// A card is drawn again only when what it shows changes (a move on a board of hundreds draws one),
// so "overdue" cannot be worked out once while drawing: a board left open overnight must mark the
// tasks due yesterday when the day changes, with nothing else happening on the page.
describe("a board left open overnight", () => {
	afterEach(() => vi.useRealTimers());

	it("marks a task overdue when the day it was due ends", async () => {
		stubLayout();
		// Real time keeps running (msw, the page), the clock starts a few seconds before midnight.
		vi.useFakeTimers({
			shouldAdvanceTime: true,
			now: new Date(2026, 10, 17, 23, 59, 50),
		});
		await renderApp("/w/acme/p/PUL/board", {
			db: {
				tasks: [
					makeTask({ number: 1, title: "Due today", dueDate: "2026-11-17" }),
				],
			},
		});
		const card = (await screen.findByText("Due today")).closest("li");
		if (!card) throw new Error("no card");
		expect(within(card).getByText("17 nov")).toBeInTheDocument();
		expect(card.querySelector("[data-overdue]")).toBeNull();

		await act(async () => {
			vi.advanceTimersByTime(20_000);
		});

		expect(card.querySelector("[data-overdue]")).not.toBeNull();
		expect(within(card).getByText(/Vencida/)).toBeInTheDocument();
	});
});
