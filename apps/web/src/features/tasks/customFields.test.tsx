import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	makeEvent,
	makeField,
	makeMember,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const gus = makeUser({ id: "u3", name: "Gus Soto", email: "gus@example.com" });
const people = {
	users: [ana, beto, gus],
	members: {
		w1: [
			makeMember(ana, "admin"),
			makeMember(beto, "member"),
			makeMember(gus, "guest"),
		],
	},
};

const client = makeField();
const notes = makeField({
	id: "f2",
	name: "Notas",
	kind: "text",
	options: [],
	position: "a1",
});
const hours = makeField({
	id: "f3",
	name: "Horas",
	kind: "number",
	options: [],
	position: "a2",
});
const due = makeField({
	id: "f4",
	name: "Entrega",
	kind: "date",
	options: [],
	position: "a3",
});
const qa = makeField({
	id: "f5",
	name: "QA",
	kind: "person",
	options: [],
	position: "a4",
});
const all = [client, notes, hours, due, qa];

const tasks = () => [
	makeTask({ number: 1, title: "Preparar el lanzamiento" }),
	makeTask({ number: 2, title: "Escribir las notas" }),
	makeTask({ number: 3, title: "Arreglar el login" }),
];
const open = (db: Record<string, unknown> = {}, ref = "PUL-1") =>
	renderApp(`/w/acme/t/${ref}`, {
		db: {
			...people,
			tasks: tasks(),
			customFields: structuredClone(all),
			...db,
		},
	});
const patches = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) =>
	db.calls
		.filter((c) => c.method === "PATCH" && c.path === "/tasks/t1")
		.map((c) => c.body);

afterEach(() => {
	document.getElementById("pulso-live")?.remove();
});

describe("custom fields in the properties panel", () => {
	it("shows a control for each kind with the task's values", async () => {
		await open({
			fieldValues: {
				t1: {
					f1: "o2",
					f2: "Contrato firmado",
					f3: 12.5,
					f4: "2026-12-01",
					f5: "u2",
				},
			},
		});
		expect(
			await screen.findByRole("combobox", { name: "Cliente" }),
		).toHaveTextContent("Globex");
		expect(screen.getByRole("textbox", { name: "Notas" })).toHaveValue(
			"Contrato firmado",
		);
		expect(screen.getByRole("spinbutton", { name: "Horas" })).toHaveValue(12.5);
		expect(screen.getByLabelText("Entrega")).toHaveValue("2026-12-01");
		expect(screen.getByRole("combobox", { name: "QA" })).toHaveTextContent(
			"Beto Ruiz",
		);
		await expectNoA11yViolations();
	});

	it("shows nothing when the project has no fields", async () => {
		await open({ customFields: [] });
		await screen.findByRole("combobox", { name: "Tipo" });
		expect(screen.queryByRole("combobox", { name: "Cliente" })).toBeNull();
	});

	it("saves a select with its colours at once", async () => {
		const { user, db } = await open();
		await user.click(await screen.findByRole("combobox", { name: "Cliente" }));
		const option = await screen.findByRole("option", { name: "ACME" });
		expect(option.querySelector("span[style]")).not.toBeNull();
		expect(
			screen.getByRole("option", { name: "Sin valor" }),
		).toBeInTheDocument();
		await user.click(option);
		await waitFor(() => expect(db.fieldValues.t1?.f1).toBe("o1"));
		expect(patches(db)).toEqual([{ fields: { f1: "o1" } }]);
		// Back to no value clears it.
		await user.click(screen.getByRole("combobox", { name: "Cliente" }));
		await user.click(await screen.findByRole("option", { name: "Sin valor" }));
		await waitFor(() => expect(db.fieldValues.t1?.f1).toBeUndefined());
		expect(patches(db)[1]).toEqual({ fields: { f1: null } });
	});

	it("saves the text when the person leaves the field, and not before", async () => {
		const { user, db } = await open();
		const box = await screen.findByRole("textbox", { name: "Notas" });
		await user.type(box, "Hola");
		expect(patches(db)).toEqual([]);
		await user.tab();
		await waitFor(() =>
			expect(patches(db)).toEqual([{ fields: { f2: "Hola" } }]),
		);
		expect(db.fieldValues.t1?.f2).toBe("Hola");
		// Emptying it clears the value.
		await user.clear(box);
		await user.tab();
		await waitFor(() =>
			expect(patches(db).at(-1)).toEqual({ fields: { f2: null } }),
		);
	});

	it("saves a number and a date, and refuses what is not a number", async () => {
		const { user, db } = await open();
		const hoursBox = await screen.findByRole("spinbutton", { name: "Horas" });
		await user.type(hoursBox, "7.5{Enter}");
		await waitFor(() => expect(db.fieldValues.t1?.f3).toBe(7.5));
		const date = screen.getByLabelText("Entrega");
		await user.type(date, "2026-12-24");
		await waitFor(() => expect(db.fieldValues.t1?.f4).toBe("2026-12-24"));
		expect(patches(db)).toEqual([
			{ fields: { f3: 7.5 } },
			{ fields: { f4: "2026-12-24" } },
		]);
		await user.clear(hoursBox);
		await user.type(hoursBox, "1e13{Enter}");
		expect(
			await screen.findByText("Escribe un número válido"),
		).toBeInTheDocument();
		expect(hoursBox).toHaveValue(1e13);
		expect(patches(db)).toHaveLength(2);
		expect(db.fieldValues.t1?.f3).toBe(7.5);
	});

	it("offers only assignable people in a person field", async () => {
		const { user, db } = await open();
		await user.click(await screen.findByRole("combobox", { name: "QA" }));
		const options = (await screen.findAllByRole("option")).map(
			(o) => o.textContent,
		);
		expect(options).toEqual(["Nadie", "Ana Pérez", "Beto Ruiz"]);
		await user.click(screen.getByRole("option", { name: "Beto Ruiz" }));
		await waitFor(() => expect(db.fieldValues.t1?.f5).toBe("u2"));
	});

	it("puts the value back and says why when the server refuses it", async () => {
		const { user, db } = await open({
			fieldValues: { t1: { f1: "o1" } },
			failures: {
				"PATCH /tasks/t1": {
					status: 422,
					code: "validation",
					message: "Esa opción no pertenece a este campo",
				},
			},
		});
		await user.click(await screen.findByRole("combobox", { name: "Cliente" }));
		await user.click(await screen.findByRole("option", { name: "Globex" }));
		expect(
			await screen.findByText("Esa opción no pertenece a este campo"),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.getByRole("combobox", { name: "Cliente" }),
			).toHaveTextContent("ACME"),
		);
		expect(db.fieldValues.t1?.f1).toBe("o1");
	});

	it("is read-only on an archived project", async () => {
		await renderApp("/w/acme/t/OLD-1", {
			db: {
				...people,
				tasks: [
					makeTask({
						number: 1,
						ref: "OLD-1",
						projectId: "p3",
						statusId: "p3-s1",
					}),
				],
				customFields: [makeField({ projectId: "p3" })],
			},
		});
		expect(
			await screen.findByRole("combobox", { name: "Cliente" }),
		).toBeDisabled();
	});
});

describe("a fields event from another tab", () => {
	const fieldsEvent = (): LiveEvent => ({
		type: "project",
		op: "fields",
		workspaceId: "w1",
		projectId: "p1",
		actorId: "u2",
		at: Date.now(),
	});

	it("refreshes the section without erasing the text being typed", async () => {
		const rt = installRealtime();
		const { user, db } = await open({ fieldValues: { t1: { f2: "Antes" } } });
		const box = await screen.findByRole("textbox", { name: "Notas" });
		await user.clear(box);
		await user.type(box, "A medio escri");
		// Somebody else renames the field, edits the value and adds another field.
		const field = db.customFields.find((f) => f.id === "f2");
		if (field) field.name = "Observaciones";
		db.fieldValues.t1 = { f2: "Valor de otro" };
		db.customFields.push(
			makeField({
				id: "f6",
				name: "Versión",
				kind: "text",
				options: [],
				position: "a5",
			}),
		);
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event(fieldsEvent());
		});
		expect(
			await screen.findByRole("textbox", { name: "Versión" }),
		).toBeInTheDocument();
		const same = screen.getByRole("textbox", { name: "Observaciones" });
		expect(same).toBe(box);
		expect(same).toHaveValue("A medio escri");
		// What was typed is still the person's to save.
		await user.type(same, "to");
		await user.tab();
		await waitFor(() =>
			expect(patches(db)).toEqual([{ fields: { f2: "A medio escrito" } }]),
		);
	});

	it("takes a value another person changed when nothing is being typed", async () => {
		const rt = installRealtime();
		const { db } = await open({ fieldValues: { t1: { f1: "o1" } } });
		expect(
			await screen.findByRole("combobox", { name: "Cliente" }),
		).toHaveTextContent("ACME");
		db.fieldValues.t1 = { f1: "o2" };
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event({
				type: "task",
				op: "updated",
				workspaceId: "w1",
				projectId: "p1",
				taskId: "t1",
				ref: "PUL-1",
				actorId: "u2",
				at: Date.now(),
			});
		});
		await waitFor(() =>
			expect(
				screen.getByRole("combobox", { name: "Cliente" }),
			).toHaveTextContent("Globex"),
		);
	});
});

describe("custom fields in the create dialog", () => {
	const openDialog = async (fields = all) => {
		const result = await renderApp("/w/acme/p/PUL/list", {
			db: { ...people, tasks: tasks(), customFields: structuredClone(fields) },
		});
		await result.user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		return { ...result, dialog };
	};

	it("shows up to three fields and folds the rest under 'Más campos'", async () => {
		const { user, dialog } = await openDialog();
		await within(dialog).findByRole("combobox", { name: "Cliente" });
		expect(
			within(dialog).getByRole("textbox", { name: "Notas" }),
		).toBeInTheDocument();
		expect(
			within(dialog).getByRole("spinbutton", { name: "Horas" }),
		).toBeInTheDocument();
		expect(within(dialog).queryByLabelText("Entrega")).toBeNull();
		const more = within(dialog).getByRole("button", { name: "Más campos (2)" });
		expect(more).toHaveAttribute("aria-expanded", "false");
		await user.click(more);
		expect(within(dialog).getByLabelText("Entrega")).toBeInTheDocument();
		expect(
			within(dialog).getByRole("combobox", { name: "QA" }),
		).toBeInTheDocument();
		expect(
			within(dialog).getByRole("button", { name: "Menos campos" }),
		).toHaveAttribute("aria-expanded", "true");
	});

	it("shows no fold with three fields or fewer", async () => {
		const { dialog } = await openDialog([client, notes, hours]);
		await within(dialog).findByRole("combobox", { name: "Cliente" });
		expect(
			within(dialog).queryByRole("button", { name: /Más campos/ }),
		).toBeNull();
	});

	it("creates the task with the values, sending Enter from a text field too", async () => {
		const { user, db, dialog } = await openDialog();
		await user.type(within(dialog).getByLabelText(/Título/), "Con campos");
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Cliente" }),
		);
		await user.click(await screen.findByRole("option", { name: "Globex" }));
		await user.type(
			within(dialog).getByRole("textbox", { name: "Notas" }),
			"Urgente{Enter}",
		);
		await waitFor(() =>
			expect(db.tasks.some((x) => x.title === "Con campos")).toBe(true),
		);
		const created = db.calls.find(
			(c) => c.method === "POST" && c.path === "/tasks",
		);
		expect((created?.body as { fields?: unknown } | undefined)?.fields).toEqual(
			{
				f1: "o2",
				f2: "Urgente",
			},
		);
		const id = db.tasks.find((x) => x.title === "Con campos")?.id ?? "";
		expect(db.fieldValues[id]).toEqual({ f1: "o2", f2: "Urgente" });
	});

	it("does not create the task while a number is not valid, and says why", async () => {
		const { user, db, dialog } = await openDialog();
		await user.type(within(dialog).getByLabelText(/Título/), "Con horas");
		const hoursBox = within(dialog).getByRole("spinbutton", { name: "Horas" });
		await user.type(hoursBox, "1e13{Enter}");
		expect(
			await within(dialog).findByText("Escribe un número válido"),
		).toBeInTheDocument();
		// What was typed stays, and neither Enter nor the buttons send the task without it.
		expect(hoursBox).toHaveValue(1e13);
		await user.click(within(dialog).getByRole("button", { name: "Crear" }));
		await user.click(
			within(dialog).getByRole("button", { name: "Crear y seguir" }),
		);
		expect(db.calls.filter((c) => c.path === "/tasks")).toEqual([]);
		await user.clear(hoursBox);
		await user.type(hoursBox, "12{Enter}");
		await waitFor(() =>
			expect(db.tasks.some((x) => x.title === "Con horas")).toBe(true),
		);
		const created = db.calls.find(
			(c) => c.method === "POST" && c.path === "/tasks",
		);
		expect((created?.body as { fields?: unknown } | undefined)?.fields).toEqual(
			{ f3: 12 },
		);
	});

	it("does not hold the task for a number folded away under 'Más campos'", async () => {
		const { user, db, dialog } = await openDialog([
			client,
			notes,
			due,
			{ ...hours, position: "a9" },
		]);
		await user.type(within(dialog).getByLabelText(/Título/), "Plegada");
		await user.click(
			within(dialog).getByRole("button", { name: "Más campos (1)" }),
		);
		await user.type(
			within(dialog).getByRole("spinbutton", { name: "Horas" }),
			"1e13",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Menos campos" }),
		);
		expect(
			within(dialog).queryByRole("spinbutton", { name: "Horas" }),
		).toBeNull();
		await user.click(within(dialog).getByRole("button", { name: "Crear" }));
		await waitFor(() =>
			expect(db.tasks.some((x) => x.title === "Plegada")).toBe(true),
		);
	});

	it("sends no fields when none was filled", async () => {
		const { user, db, dialog } = await openDialog();
		await user.type(within(dialog).getByLabelText(/Título/), "Sin campos");
		await user.click(within(dialog).getByRole("button", { name: "Crear" }));
		await waitFor(() =>
			expect(db.tasks.some((x) => x.title === "Sin campos")).toBe(true),
		);
		const created = db.calls.find(
			(c) => c.method === "POST" && c.path === "/tasks",
		);
		expect(created?.body).not.toHaveProperty("fields");
	});
});

describe("filters by custom fields", () => {
	const seeded = {
		...people,
		tasks: tasks(),
		customFields: [client, qa, notes],
		fieldValues: { t1: { f1: "o1", f5: "u2" }, t2: { f1: "o2" } },
	};
	const searches = (db: { calls: { path: string; body: unknown }[] }) =>
		db.calls
			.filter((c) => c.path.endsWith("/tasks/search"))
			.map((c) => c.body as { filter: { conditions: unknown[] } });

	it("offers the select and person fields, not the others, and filters 'Cliente es ACME'", async () => {
		const { user, db, path } = await renderApp("/w/acme/p/PUL/list", {
			db: seeded,
		});
		await screen.findByText("Mostrando 3 de 3");
		await user.click(screen.getByRole("button", { name: "Añadir filtro" }));
		const menu = await screen.findByRole("menu");
		expect(
			within(menu).getByRole("menuitem", { name: "QA" }),
		).toBeInTheDocument();
		expect(within(menu).queryByRole("menuitem", { name: "Notas" })).toBeNull();
		await user.click(within(menu).getByRole("menuitem", { name: "Cliente" }));
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: Cliente",
		});
		expect(
			within(picker)
				.getAllByRole("checkbox")
				.map(
					(b) =>
						b.getAttribute("aria-label") ?? b.closest("label")?.textContent,
				),
		).toEqual(["sin valor", "ACME", "Globex"]);
		await user.click(within(picker).getByRole("checkbox", { name: "ACME" }));
		await screen.findByText("Mostrando 1 de 3");
		expect(searches(db).at(-1)?.filter.conditions).toEqual([
			{ field: "cf:f1", op: "is", values: ["o1"] },
		]);
		expect(new URLSearchParams(path().split("?")[1]).get("f")).toBe(
			"cf%3Af1:o1",
		);
		expect(
			screen.getByRole("button", { name: /^Cliente es ACME$/ }),
		).toBeInTheDocument();
	});

	it("filters a person field by 'sin valor' and reads the filter back from the address", async () => {
		const f = new URLSearchParams({ f: "cf%3Af5!:none" }).toString();
		await renderApp(`/w/acme/p/PUL/list?${f}`, { db: seeded });
		await screen.findByText("Mostrando 1 de 3");
		expect(
			screen.getByRole("button", { name: /^QA no es sin valor$/ }),
		).toBeInTheDocument();
	});

	it("marks a deleted field as '(campo borrado)' and lets the person remove it", async () => {
		const f = new URLSearchParams({ f: "cf%3Agone:x" }).toString();
		const { user, db, path } = await renderApp(`/w/acme/p/PUL/list?${f}`, {
			db: seeded,
		});
		const chip = await screen.findByRole("button", {
			name: /^\(campo borrado\) es/,
		});
		// The server left the condition out: every task still shows.
		await screen.findByText("Mostrando 3 de 3");
		expect(searches(db).at(-1)?.filter.conditions).toEqual([
			{ field: "cf:gone", op: "is", values: ["x"] },
		]);
		await user.click(chip);
		await user.click(await screen.findByRole("button", { name: "Quitar" }));
		await waitFor(() => expect(path()).not.toContain("gone"));
	});
});

describe("history of a custom field", () => {
	it("names the options of a select", async () => {
		await open({
			events: [
				makeEvent({
					kind: "field",
					data: {
						fieldId: "f1",
						name: "Cliente",
						kind: "select",
						from: "o1",
						to: "o2",
					},
				}),
			],
		});
		expect(
			await screen.findByText("Ana Pérez cambió Cliente de ACME a Globex"),
		).toBeInTheDocument();
	});

	it("names people, dates and empty values", async () => {
		await open({
			events: [
				makeEvent({
					id: "e1",
					kind: "field",
					data: {
						fieldId: "f5",
						name: "QA",
						kind: "person",
						from: null,
						to: "u2",
					},
				}),
				makeEvent({
					id: "e2",
					kind: "field",
					createdAt: 1_700_000_001_000,
					data: {
						fieldId: "f2",
						name: "Notas",
						kind: "text",
						from: "a",
						to: null,
					},
				}),
			],
		});
		expect(
			await screen.findByText("Ana Pérez cambió QA de sin valor a Beto Ruiz"),
		).toBeInTheDocument();
		expect(
			await screen.findByText("Ana Pérez cambió Notas de a a sin valor"),
		).toBeInTheDocument();
	});

	it("reads an option that was removed as deleted", async () => {
		await open({
			events: [
				makeEvent({
					kind: "field",
					data: {
						fieldId: "f1",
						name: "Cliente",
						kind: "select",
						from: "gone",
						to: "o2",
					},
				}),
			],
		});
		expect(
			await screen.findByText(
				"Ana Pérez cambió Cliente de (eliminado) a Globex",
			),
		).toBeInTheDocument();
	});
});

describe("the t shortcut in a list", () => {
	it("opens the type of the focused row in its panel", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { ...people, tasks: tasks() },
		});
		const link = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		link.focus();
		await user.keyboard("t");
		// The panel opens on the task and its type picker is the one that opens.
		const list = await screen.findByRole("listbox");
		expect(
			within(list).getByRole("option", { name: "Historia" }),
		).toBeInTheDocument();
		const panel = screen.getByRole("dialog", { hidden: true });
		expect(panel).toHaveAttribute("data-shortcut-scope", "task");
		expect(
			within(panel).getByRole("combobox", { name: "Tipo", hidden: true }),
		).toHaveAttribute("aria-expanded", "true");
	});
});

describe("create dialog and fields deleted while it is open", () => {
	it("sends no value of a field or option that was deleted in another tab", async () => {
		const rt = installRealtime();
		const { user, db } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				...people,
				tasks: tasks(),
				customFields: structuredClone([client, notes, hours]),
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.type(within(dialog).getByLabelText(/Título/), "Con restos");
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Cliente" }),
		);
		await user.click(await screen.findByRole("option", { name: "Globex" }));
		await user.type(
			within(dialog).getByRole("textbox", { name: "Notas" }),
			"Texto",
		);
		await user.tab();
		// Another tab removes the option Globex and the field Notas.
		const cliente = db.customFields.find((f) => f.id === "f1");
		if (cliente) cliente.options = cliente.options.filter((o) => o.id !== "o2");
		db.customFields = db.customFields.filter((f) => f.id !== "f2");
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event({
				type: "project",
				op: "fields",
				workspaceId: "w1",
				projectId: "p1",
				actorId: "u2",
				at: Date.now(),
			});
		});
		await waitFor(() =>
			expect(
				within(dialog).queryByRole("textbox", { name: "Notas" }),
			).toBeNull(),
		);
		await user.click(within(dialog).getByRole("button", { name: "Crear" }));
		await waitFor(() =>
			expect(db.tasks.some((x) => x.title === "Con restos")).toBe(true),
		);
		const created = db.calls.find(
			(c) => c.method === "POST" && c.path === "/tasks",
		);
		expect(created?.body).not.toHaveProperty("fields");
	});
});
