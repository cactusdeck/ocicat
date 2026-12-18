import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { makeStatuses, makeTask } from "../../testing/fixtures";
import { renderApp } from "../../testing/render";

const TODO = "p1-s1";
const DOING = "p1-s2";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "Por hacer" and "En curso" hold one task each; `limit` is the limit of both. */
const seed = (limit: number) => ({
	statuses: [
		...makeStatuses("p1").map((s) =>
			s.id === TODO || s.id === DOING ? { ...s, wipLimit: limit } : s,
		),
		...makeStatuses("p2"),
	],
	tasks: [
		makeTask({ number: 1, statusId: TODO, title: "Alfa" }),
		makeTask({ number: 2, statusId: DOING, title: "Beta" }),
	],
});

beforeEach(() => localStorage.clear());

describe("the WIP warning when a task is created or changes status", () => {
	it("create sheet: creating into a full column warns", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/list", { db: seed(1) });
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"Gamma",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		expect(
			await screen.findByText("«Por hacer» pasó su límite: 2 / 1"),
		).toBeInTheDocument();
		expect(db.tasks.some((t) => t.title === "Gamma")).toBe(true);
	});

	it("create sheet: a column under its limit does not warn", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/list", { db: seed(5) });
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"Gamma",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() => expect(db.tasks).toHaveLength(3));
		await wait(150);
		expect(screen.queryByText(/pasó su límite/)).toBeNull();
	});

	it("sub-task quick add: warns when the sub-task fills the first column past its limit", async () => {
		const { user } = await renderApp("/w/acme/t/PUL-1", { db: seed(1) });
		await user.click(
			await screen.findByRole("button", { name: "Añadir sub-tarea" }),
		);
		await user.keyboard("Child{Enter}");
		expect(
			await screen.findByText("«Por hacer» pasó su límite: 2 / 1"),
		).toBeInTheDocument();
	});

	it("task panel: a status change into a full column warns; another edit does not", async () => {
		const { user, db } = await renderApp("/w/acme/t/PUL-1", { db: seed(1) });
		await user.click(
			await screen.findByRole("combobox", { name: "Prioridad" }),
		);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		await waitFor(() => expect(db.tasks[0]?.priority).toBe("high"));
		await wait(150);
		expect(screen.queryByText(/pasó su límite/)).toBeNull();
		await user.click(screen.getByRole("combobox", { name: "Estado" }));
		await user.click(await screen.findByRole("option", { name: "En curso" }));
		expect(
			await screen.findByText("«En curso» pasó su límite: 2 / 1"),
		).toBeInTheDocument();
	});
});
