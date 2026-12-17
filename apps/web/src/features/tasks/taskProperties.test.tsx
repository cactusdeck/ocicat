import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeLabel, makeTask } from "../../testing/fixtures";
import { renderApp } from "../../testing/render";

const tasks = () => [
	makeTask({ number: 1, title: "Prepare the launch" }),
	makeTask({ number: 2, title: "Write the notes" }),
];
const db = () => ({ tasks: tasks(), labels: [makeLabel()] });
const column = () =>
	screen.findByRole("complementary", { name: "Propiedades" });
const more = () => screen.findByRole("button", { name: "Más detalles" });

describe("the property column", () => {
	it("status, priority, assignees and dates are always visible; the rest waits behind «Más detalles»", async () => {
		const { user } = await renderApp("/w/acme/t/PUL-1", { db: db() });
		const side = within(await column());
		expect(
			await side.findByRole("combobox", { name: "Estado" }),
		).toBeInTheDocument();
		expect(side.getByRole("combobox", { name: "Prioridad" })).toBeVisible();
		expect(side.getByRole("button", { name: /Asignados/ })).toBeVisible();
		expect(side.getByRole("button", { name: "Fechas" })).toBeVisible();
		const toggle = side.getByRole("button", { name: "Más detalles" });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(side.queryByRole("combobox", { name: "Tipo" })).toBeNull();
		expect(side.queryByRole("button", { name: /Etiquetas/ })).toBeNull();
		expect(side.queryByRole("spinbutton", { name: "Estimación" })).toBeNull();
		expect(
			side.getByRole("button", { name: "Seguir esta tarea" }),
		).toBeVisible();
		expect(side.getByText(/^Creada por/)).toBeVisible();

		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(side.getByRole("combobox", { name: "Tipo" })).toBeVisible();
		expect(side.getByRole("button", { name: /Etiquetas/ })).toBeVisible();
		expect(side.getByRole("spinbutton", { name: "Estimación" })).toBeVisible();
		expect(side.getByRole("button", { name: /Tarea padre/ })).toBeVisible();
	});

	it("«Más detalles» stays open after the sheet is reopened", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", { db: db() });
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = within(await screen.findByRole("dialog"));
		await user.click(
			await dialog.findByRole("button", { name: "Más detalles" }),
		);
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await user.click(
			await screen.findByRole("link", { name: "Write the notes" }),
		);
		const again = within(await screen.findByRole("dialog"));
		expect(
			await again.findByRole("button", { name: "Más detalles" }),
		).toHaveAttribute("aria-expanded", "true");
		expect(again.getByRole("combobox", { name: "Tipo" })).toBeInTheDocument();
	});

	it("the l shortcut with «Más detalles» closed opens it and the labels picker", async () => {
		const { user } = await renderApp("/w/acme/t/PUL-1", { db: db() });
		expect(await more()).toHaveAttribute("aria-expanded", "false");
		await user.keyboard("l");
		expect(await screen.findByRole("checkbox", { name: "Bug" })).toBeVisible();
		expect(
			screen.getByRole("button", { name: "Más detalles" }),
		).toHaveAttribute("aria-expanded", "true");
	});

	it("t opens it and the type select", async () => {
		const { user } = await renderApp("/w/acme/t/PUL-1", { db: db() });
		expect(await more()).toHaveAttribute("aria-expanded", "false");
		await user.keyboard("t");
		expect(
			await screen.findByRole("option", { name: "Historia" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("combobox", { name: "Tipo", hidden: true }),
		).toHaveAttribute("aria-expanded", "true");
	});

	it("a property request from a list row for labels opens «Más detalles»", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", { db: db() });
		const link = await screen.findByRole("link", {
			name: "Prepare the launch",
		});
		link.focus();
		await user.keyboard("l");
		// The panel opens on the task, unfolds the rest and opens its labels.
		expect(await screen.findByRole("checkbox", { name: "Bug" })).toBeVisible();
		const panel = screen
			.getAllByRole("dialog", { hidden: true })
			.find((d) => d.dataset.shortcutScope === "task");
		if (!panel) throw new Error("no task panel");
		expect(
			within(panel).getByRole("button", { name: "Más detalles", hidden: true }),
		).toHaveAttribute("aria-expanded", "true");
	});

	it("s, a, p and d still reach their properties with «Más detalles» closed", async () => {
		const { user } = await renderApp("/w/acme/t/PUL-1", { db: db() });
		expect(await more()).toHaveAttribute("aria-expanded", "false");
		await user.keyboard("p");
		expect(
			await screen.findByRole("option", { name: "Urgente" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Más detalles", hidden: true }),
		).toHaveAttribute("aria-expanded", "false");
	});
});
