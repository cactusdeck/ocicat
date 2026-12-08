import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeLabel,
	makeMember,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const URL = "/w/acme/p/PUL/board";
const backdrop = () =>
	document.querySelector<HTMLElement>("[data-board-background]");
const cardOf = async (title: string) =>
	(await screen.findByText(title)).closest("li") as HTMLElement;

describe("the board's background", () => {
	it("is not there when the project has none", async () => {
		await renderApp(URL, { db: { tasks: [makeTask()] } });
		await cardOf("Task 1");
		expect(backdrop()).toBeNull();
	});

	it("paints a palette color behind the columns, under the scrim", async () => {
		await renderApp(URL, {
			db: {
				tasks: [makeTask()],
				backgrounds: { p1: { kind: "color", color: "blue" } },
			},
		});
		await cardOf("Task 1");
		const box = backdrop();
		expect(box).not.toBeNull();
		expect(box?.dataset.boardBackground).toBe("color");
		expect(box?.style.getPropertyValue("--board-bg")).toBe("var(--color-blue)");
		// The columns are inside it.
		expect(
			box?.querySelector(`[aria-label="Tablero de tareas"]`),
		).not.toBeNull();
	});

	it("paints the image from its private url", async () => {
		const url = "/api/v1/projects/p1/background?v=img1";
		await renderApp(URL, {
			db: {
				tasks: [makeTask()],
				backgrounds: { p1: { kind: "image", url } },
			},
		});
		await cardOf("Task 1");
		expect(backdrop()?.dataset.boardBackground).toBe("image");
		expect(backdrop()?.style.getPropertyValue("--board-bg")).toContain(
			`url("${url}")`,
		);
	});

	it("is seen by a guest, who has no way to change it", async () => {
		const gus = makeUser({ id: "u3", name: "Gus Soto" });
		const { path } = await renderApp(URL, {
			db: {
				users: [makeUser(), gus],
				members: {
					w1: [makeMember(makeUser(), "admin"), makeMember(gus, "guest")],
				},
				session: "u3",
				guestGrants: ["p1"],
				tasks: [makeTask()],
				backgrounds: { p1: { kind: "color", color: "violet" } },
			},
		});
		await cardOf("Task 1");
		expect(backdrop()?.style.getPropertyValue("--board-bg")).toBe(
			"var(--color-violet)",
		);
		expect(path()).toBe(URL);
		const tabs = screen.getByRole("navigation", {
			name: "Secciones del proyecto",
		});
		expect(
			within(tabs).queryByRole("link", { name: "Ajustes" }),
		).not.toBeInTheDocument();
	});

	it("cannot be changed by a guest: the General settings send them back to the project", async () => {
		const gus = makeUser({ id: "u3", name: "Gus Soto" });
		const { path } = await renderApp("/w/acme/p/PUL/settings", {
			db: {
				users: [makeUser(), gus],
				members: {
					w1: [makeMember(makeUser(), "admin"), makeMember(gus, "guest")],
				},
				session: "u3",
				guestGrants: ["p1"],
			},
		});
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL"));
		expect(
			screen.queryByRole("heading", { name: "Fondo del tablero" }),
		).not.toBeInTheDocument();
	});

	it("follows a change made elsewhere (the project's live `updated`)", async () => {
		const rt = installRealtime();
		const { db } = await renderApp(URL, { db: { tasks: [makeTask()] } });
		await cardOf("Task 1");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		expect(backdrop()).toBeNull();
		db.backgrounds.p1 = { kind: "color", color: "teal" };
		const event: LiveEvent = {
			type: "project",
			op: "updated",
			workspaceId: "w1",
			projectId: "p1",
			actorId: "u2",
			at: Date.now(),
		};
		await act(async () => rt.event(event));
		await waitFor(() =>
			expect(backdrop()?.style.getPropertyValue("--board-bg")).toBe(
				"var(--color-teal)",
			),
		);
		delete db.backgrounds.p1;
		await act(async () => rt.event({ ...event, at: Date.now() }));
		await waitFor(() => expect(backdrop()).toBeNull());
	});
});

describe("density on the board", () => {
	const labels = ["Bug", "Web", "API", "Mobile"].map((name, i) =>
		makeLabel({ id: `l${i + 1}`, name }),
	);
	const seed = (density: "comfortable" | "compact") => ({
		users: [makeUser({ density }), makeUser({ id: "u2", name: "Beto Ruiz" })],
		labels,
		tasks: [
			makeTask({ number: 1, title: "Launch", type: "epic" }),
			makeTask({
				number: 2,
				title: "With everything",
				epicId: "t1",
				labelIds: ["l1", "l2", "l3", "l4"],
			}),
		],
	});

	it("comfortable: the card names its epic and shows three labels, then +1", async () => {
		await renderApp(URL, { db: seed("comfortable") });
		const card = within(await cardOf("With everything"));
		expect(await card.findByText("Launch")).toBeInTheDocument();
		expect(card.getByText("API")).toBeInTheDocument();
		expect(card.getByText("+1")).toBeInTheDocument();
		expect(document.documentElement.dataset.density).toBe("comfortable");
	});

	it("compact (from the profile): no epic name, two labels, then +2", async () => {
		await renderApp(URL, { db: seed("compact") });
		await waitFor(() =>
			expect(document.documentElement.dataset.density).toBe("compact"),
		);
		const card = within(await cardOf("With everything"));
		expect(await card.findByText("+2")).toBeInTheDocument();
		expect(card.getByText("Bug")).toBeInTheDocument();
		expect(card.getByText("Web")).toBeInTheDocument();
		expect(card.queryByText("API")).toBeNull();
		expect(card.queryByText("Launch")).toBeNull();
		expect(card.getByText("+2")).toHaveAttribute("title", "API, Mobile");
	});
});
