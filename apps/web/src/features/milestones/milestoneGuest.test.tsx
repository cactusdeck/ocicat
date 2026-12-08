import type { ViewConfig } from "@cactusdeck/pulso-shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderApp } from "../../testing/render";
import type { FakeView } from "../../testing/viewHandlers";
import { asGuest, milestoneDb } from "./milestoneTestKit";

const searches = (db: { calls: { path: string; body: unknown }[] }) =>
	db.calls
		.filter((c) => c.path.endsWith("/tasks/search"))
		.map((c) => c.body as { filter: ViewConfig["filter"] });
const counts = (db: { calls: { path: string; body: unknown }[] }) =>
	db.calls.filter((c) => c.path.endsWith("/tasks/counts"));

describe("a guest following a milestone address", () => {
	it("sees the workspace list without the milestone parts: no error, no chip, nothing sent", async () => {
		const { db, path } = await renderApp(
			"/w/acme/tasks?f=milestone:m1;priority:none&group=milestone",
			{ db: { ...asGuest, ...milestoneDb() } },
		);
		expect(await screen.findByText("Open item")).toBeInTheDocument();
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByText(/hito/i)).toBeNull();
		expect(screen.queryByText(/no disponible/i)).toBeNull();
		for (const body of [...searches(db), ...counts(db).map((c) => c.body)]) {
			expect(JSON.stringify(body)).not.toContain("milestone");
		}
		expect(path()).toContain("group=milestone");
	});

	it("does not write the milestone parts back into the address when the guest changes the view", async () => {
		const { user, path } = await renderApp(
			"/w/acme/p/PUL/list?f=milestone:m1;priority:none&group=milestone",
			{ db: { ...asGuest, ...milestoneDb() } },
		);
		await screen.findByText("Open item");
		await user.click(screen.getByRole("button", { name: "Vista" }));
		// The first one is the grouping (the sort comes after it).
		const [byPriority] = await screen.findAllByRole("menuitemcheckbox", {
			name: "Prioridad",
		});
		if (byPriority) await user.click(byPriority);
		await waitFor(() => expect(path()).toContain("group=priority"));
		expect(path()).not.toContain("milestone");
	});

	it("opens a shared view that carries a milestone condition without it", async () => {
		const view: FakeView = {
			id: "v1",
			workspaceId: "w1",
			projectId: "p1",
			ownerId: "u1",
			name: "Of the beta",
			shared: true,
			config: {
				layout: "list",
				filter: {
					conditions: [{ field: "milestone", op: "is", values: ["m1"] }],
				},
				sort: { field: "rank", dir: "asc" },
				groupBy: "milestone",
			},
			createdAt: 1_700_000_000_000,
			updatedAt: 1_700_000_000_000,
		};
		const { user, db, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { ...asGuest, ...milestoneDb(), views: [view] },
		});
		await screen.findByText("Open item");
		await user.click(
			await screen.findByRole("button", { name: "Sin guardar" }),
		);
		const menu = await screen.findByRole("menu");
		await user.click(within(menu).getByText("Of the beta"));
		await waitFor(() => expect(path()).toContain("view=v1"));
		expect(path()).not.toContain("milestone");
		await screen.findByText("Open item");
		expect(screen.queryByRole("alert")).toBeNull();
		for (const body of searches(db))
			expect(JSON.stringify(body)).not.toContain("milestone");
	});

	it("still gets the server's 422 if a milestone condition ever reached it", async () => {
		const { db } = await renderApp("/w/acme/tasks", {
			db: { ...asGuest, ...milestoneDb() },
		});
		await screen.findByText("Open item");
		const res = await fetch("/api/v1/workspaces/w1/tasks/search", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				filter: {
					conditions: [{ field: "milestone", op: "is", values: ["m1"] }],
				},
				sort: { field: "rank", dir: "asc" },
				today: "2026-11-16",
				limit: 10,
			}),
		});
		expect(res.status).toBe(422);
		void db;
	});
});
