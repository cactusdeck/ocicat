import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeField,
	makeMember,
	makeTask,
	makeUser,
} from "../../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../../testing/render";

const ana = makeUser();
const gus = makeUser({ id: "u3", name: "Gus Soto", email: "gus@example.com" });
const asGuest = {
	users: [ana, gus],
	members: { w1: [makeMember(ana, "admin"), makeMember(gus, "guest")] },
	session: "u3",
	guestGrants: ["p1"],
	passwords: { u3: "x" },
};
const URL = "/w/acme/p/PUL/settings/fields";
const calls = (
	db: { calls: { method: string; path: string; body: unknown }[] },
	method: string,
	prefix: string,
) => db.calls.filter((c) => c.method === method && c.path.startsWith(prefix));

const text = makeField({
	id: "f2",
	name: "Notas",
	kind: "text",
	options: [],
	position: "a1",
});

describe("project settings: Campos", () => {
	it("is a tab of the project settings", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/settings");
		await user.click(await screen.findByRole("link", { name: "Campos" }));
		expect(path()).toBe(URL);
		expect(
			await screen.findByRole("heading", { level: 2, name: "Campos" }),
		).toBeInTheDocument();
		expect(
			await screen.findByText(
				"Este proyecto aún no tiene campos personalizados.",
			),
		).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("creates a field of each kind", async () => {
		const { user, db } = await renderApp(URL);
		const kinds = [
			["Texto", "text"],
			["Número", "number"],
			["Fecha", "date"],
			["Selección", "select"],
			["Persona", "person"],
		] as const;
		for (const [label, kind] of kinds) {
			await user.type(
				await screen.findByRole("textbox", { name: "Nombre del campo" }),
				`Campo ${kind}`,
			);
			await user.click(screen.getByRole("combobox", { name: "Tipo de campo" }));
			await user.click(await screen.findByRole("option", { name: label }));
			await user.click(screen.getByRole("button", { name: "Añadir campo" }));
			await waitFor(() =>
				expect(db.customFields.map((f) => f.kind)).toContain(kind),
			);
			expect(
				await screen.findByRole("textbox", {
					name: `Nombre del campo Campo ${kind}`,
				}),
			).toBeInTheDocument();
		}
		expect(calls(db, "POST", "/projects/p1/fields").map((c) => c.body)).toEqual(
			kinds.map(([, kind]) => ({ name: `Campo ${kind}`, kind })),
		);
	});

	it("shows the server's message for a repeated name", async () => {
		const { user } = await renderApp(URL, {
			db: { customFields: [makeField()] },
		});
		await user.type(
			await screen.findByRole("textbox", { name: "Nombre del campo" }),
			"cliente",
		);
		await user.click(screen.getByRole("button", { name: "Añadir campo" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Ya existe un campo con ese nombre",
		);
	});

	it("renames a field with Enter", async () => {
		const { user, db } = await renderApp(URL, {
			db: { customFields: [makeField()] },
		});
		const input = await screen.findByRole("textbox", {
			name: "Nombre del campo Cliente",
		});
		await user.clear(input);
		await user.type(input, "Empresa{Enter}");
		await waitFor(() => expect(db.customFields[0]?.name).toBe("Empresa"));
		expect(calls(db, "PATCH", "/fields/f1")[0]?.body).toEqual({
			name: "Empresa",
		});
	});

	it("reorders with the buttons and says where the field ended up", async () => {
		const { user, db } = await renderApp(URL, {
			db: { customFields: [makeField(), text] },
		});
		const up = await screen.findByRole("button", { name: "Subir Notas" });
		expect(
			screen.getByRole("button", { name: "Subir Cliente" }),
		).toBeDisabled();
		await user.click(up);
		await waitFor(() =>
			expect(calls(db, "POST", "/fields/f2/move")[0]?.body).toEqual({
				afterFieldId: null,
			}),
		);
		expect(
			await screen.findByText("Notas: posición 1 de 2"),
		).toBeInTheDocument();
		await waitFor(() => {
			const names = screen
				.getAllByRole("textbox", { name: /^Nombre del campo / })
				.map((i) => (i as HTMLInputElement).value);
			expect(names).toEqual(["Notas", "Cliente"]);
		});
		// The pressed button stayed under the keyboard: the pair just swapped.
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Bajar Notas" })).toHaveFocus(),
		);
	});

	it("edits the options of a select: add, rename, colour", async () => {
		const { user, db } = await renderApp(URL, {
			db: { customFields: [makeField()] },
		});
		const list = await screen.findByRole("list", {
			name: "Opciones de Cliente",
		});
		expect(within(list).getAllByRole("listitem")).toHaveLength(2);
		await user.type(
			screen.getByRole("textbox", { name: "Añadir una opción a Cliente" }),
			"Initech",
		);
		await user.click(screen.getByRole("button", { name: "Añadir opción" }));
		await waitFor(() =>
			expect(db.customFields[0]?.options.map((o) => o.name)).toEqual([
				"ACME",
				"Globex",
				"Initech",
			]),
		);
		const name = await screen.findByRole("textbox", {
			name: "Nombre de la opción ACME",
		});
		await user.clear(name);
		await user.type(name, "ACME SA{Enter}");
		await waitFor(() =>
			expect(db.customFields[0]?.options[0]?.name).toBe("ACME SA"),
		);
		await user.click(
			screen.getByRole("button", { name: "Color de la opción Globex" }),
		);
		const palette = await screen.findByRole("dialog", {
			name: "Color de la opción Globex",
		});
		await user.click(within(palette).getByRole("radio", { name: "Rojo" }));
		await waitFor(() =>
			expect(db.customFields[0]?.options[1]?.color).toBe("red"),
		);
		expect(calls(db, "PATCH", "/fields/f1").map((c) => c.body)).toEqual([
			{ addOptions: [{ name: "Initech", color: "gray" }] },
			{ updateOptions: [{ id: "o1", name: "ACME SA" }] },
			{ updateOptions: [{ id: "o2", color: "red" }] },
		]);
	});

	it("says how many tasks lose the option before removing it", async () => {
		const { user, db } = await renderApp(URL, {
			db: {
				customFields: [makeField()],
				tasks: [
					makeTask({ number: 1 }),
					makeTask({ number: 2 }),
					makeTask({ number: 3 }),
				],
				fieldValues: { t1: { f1: "o1" }, t2: { f1: "o1" }, t3: { f1: "o2" } },
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Quitar la opción ACME" }),
		);
		const dialog = await screen.findByRole("dialog");
		expect(
			await within(dialog).findByText("2 tareas perderán este valor."),
		).toBeInTheDocument();
		expect(dialog).toHaveAccessibleName("¿Quitar la opción ACME?");
		await user.click(within(dialog).getByRole("button", { name: "Quitar" }));
		await waitFor(() =>
			expect(db.customFields[0]?.options.map((o) => o.id)).toEqual(["o2"]),
		);
		expect(calls(db, "PATCH", "/fields/f1")[0]?.body).toEqual({
			removeOptionIds: ["o1"],
		});
		expect(db.fieldValues.t1?.f1).toBeUndefined();
		expect(db.fieldValues.t3?.f1).toBe("o2");
	});

	it("says how many tasks lose the value before deleting, and cancelling keeps the field", async () => {
		const { user, db } = await renderApp(URL, {
			db: {
				customFields: [makeField()],
				tasks: [makeTask({ number: 1 }), makeTask({ number: 2 })],
				fieldValues: { t1: { f1: "o1" }, t2: { f1: "o2" } },
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Borrar Cliente" }),
		);
		let dialog = await screen.findByRole("dialog");
		expect(
			await within(dialog).findByText(
				"2 tareas perderán el valor de este campo. No se puede deshacer.",
			),
		).toBeInTheDocument();
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(db.customFields).toHaveLength(1);
		expect(
			screen.getByRole("button", { name: "Borrar Cliente" }),
		).toHaveFocus();

		await user.click(screen.getByRole("button", { name: "Borrar Cliente" }));
		dialog = await screen.findByRole("dialog");
		await within(dialog).findByText(/2 tareas perderán/);
		await user.click(within(dialog).getByRole("button", { name: "Borrar" }));
		await waitFor(() => expect(db.customFields).toEqual([]));
		expect(db.fieldValues.t1?.f1).toBeUndefined();
		await waitFor(() =>
			expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
		);
	});

	it("shows the page read-only to someone who cannot manage the project", async () => {
		const { db } = await renderApp(URL, {
			db: { ...asGuest, customFields: [makeField()] },
		});
		expect(await screen.findByText("Cliente")).toBeInTheDocument();
		expect(screen.getByRole("note")).toHaveTextContent(
			"Solo puedes ver los campos",
		);
		expect(screen.queryByRole("button", { name: "Añadir campo" })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Borrar/ })).toBeNull();
		expect(
			screen.queryByRole("textbox", { name: /^Nombre del campo/ }),
		).toBeNull();
		// The rest of the settings stay closed to them.
		expect(screen.queryByRole("link", { name: "Estados" })).toBeNull();
		expect(db.calls.filter((c) => c.method !== "GET")).toEqual([]);
	});
});
