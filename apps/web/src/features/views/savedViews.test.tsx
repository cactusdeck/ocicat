import type { TaskSummaryDTO, ViewConfig } from "@ocicat/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { describe, expect, it } from "vitest";
import { Providers } from "../../app/providers";
import { activateLocale } from "../../i18n";
import {
	makeLabel,
	makeMember,
	makeMeUser,
	makeStatuses,
	makeTask,
	makeUser,
	makeWorkspace,
} from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installFakeApi } from "../../testing/server";
import type { FakeView } from "../../testing/viewHandlers";
import { ShellContext } from "../shell/ShellContext";
import { ViewPicker } from "./ViewPicker";
import { useViewState } from "./viewState";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

/** 12 tasks: 3 high (two for Ana, one for Beto), 3 low, 6 without priority. */
const TASKS: TaskSummaryDTO[] = Array.from({ length: 12 }, (_, i) => {
	const n = i + 1;
	return makeTask({
		number: n,
		statusId: n % 2 === 0 ? "p1-s1" : "p1-s2",
		priority: n <= 3 ? "high" : n <= 6 ? "low" : "none",
		assigneeIds: n <= 2 ? ["u1"] : n === 3 ? ["u2"] : [],
	});
});

const cfg = (over: Partial<ViewConfig> = {}): ViewConfig => ({
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
	groupBy: "status",
	...over,
});
const high = {
	conditions: [{ field: "priority", op: "is", values: ["high"] }],
} as ViewConfig["filter"];

const saved = (over: Partial<FakeView> = {}): FakeView => ({
	id: "v1",
	workspaceId: "w1",
	projectId: "p1",
	ownerId: "u1",
	name: "High priority",
	shared: false,
	config: cfg({ filter: high }),
	createdAt: 1_700_000_000_000,
	updatedAt: 1_700_000_000_000,
	...over,
});

const asMember = { session: "u2" };
const asGuest = {
	session: "u2",
	guestGrants: ["p1"],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
};

const query = (path: string) => new URLSearchParams(path.split("?")[1] ?? "");
const calls = (db: FakeDb, method: string, path: string) =>
	db.calls.filter((c) => c.method === method && c.path === path);
const searches = (db: FakeDb) =>
	db.calls
		.filter((c) => c.path.endsWith("/tasks/search"))
		.map((c) => c.body as { filter: ViewConfig["filter"] });

const trigger = (name: string) => screen.findByRole("button", { name });

/** Opens the picker menu (the button is named after the current view). */
async function openMenu(
	user: ReturnType<typeof userEvent.setup>,
	name: string,
) {
	await user.click(await trigger(name));
	return screen.findByRole("menu");
}
async function choose(
	user: ReturnType<typeof userEvent.setup>,
	name: string,
	item: string | RegExp,
) {
	const menu = await openMenu(user, name);
	const found = within(menu).getByText(item);
	await user.click(found);
}

describe("saved views: saving", () => {
	it("'Guardar como nueva…' sends the config of the address and attaches the view", async () => {
		const { db, user, path } = await renderApp(
			"/w/acme/p/PUL/list?f=priority:high",
			{ db: { tasks: TASKS } },
		);
		await choose(user, "Sin guardar", "Guardar como nueva…");
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"Urgentes",
		);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(calls(db, "POST", "/workspaces/w1/views")).toHaveLength(1),
		);
		expect(calls(db, "POST", "/workspaces/w1/views")[0]?.body).toEqual({
			projectId: "p1",
			name: "Urgentes",
			shared: false,
			config: cfg({ filter: high }),
		});
		await trigger("Urgentes");
		expect(query(path()).get("view")).toBe(db.views[0]?.id);
		expect(query(path()).get("f")).toBe("priority:high");
		expect(screen.queryByText("Cambios sin guardar")).not.toBeInTheDocument();
	});

	it("a name that is empty is refused in the dialog, nothing is sent", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS },
		});
		await choose(user, "Sin guardar", "Guardar como nueva…");
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		expect(
			await within(dialog).findByText("Este campo es obligatorio"),
		).toBeInTheDocument();
		expect(calls(db, "POST", "/workspaces/w1/views")).toHaveLength(0);
	});

	it("shares it from the dialog when the box is ticked", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS },
		});
		await choose(user, "Sin guardar", "Guardar como nueva…");
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"Todos",
		);
		await user.click(
			within(dialog).getByRole("checkbox", {
				name: /Compartir con quien ve este proyecto/,
			}),
		);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(db.views).toHaveLength(1));
		expect(db.views[0]?.shared).toBe(true);
	});

	it("a guest cannot share: the box is disabled and says why", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS, ...asGuest },
		});
		await choose(user, "Sin guardar", "Guardar como nueva…");
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		const box = within(dialog).getByRole("checkbox", {
			name: /Compartir con quien ve este proyecto/,
		});
		expect(box).toBeDisabled();
		expect(
			within(dialog).getByText(
				/invitadas solo pueden guardar vistas personales/,
			),
		).toBeInTheDocument();
	});

	it("a failed save shows the server's reason and keeps the dialog", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS },
		});
		db.failures["POST /workspaces/w1/views"] = {
			status: 409,
			code: "conflict",
			message: "Se alcanzó el máximo de 100 vistas personales en este ámbito",
		};
		await choose(user, "Sin guardar", "Guardar como nueva…");
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"X",
		);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"Se alcanzó el máximo de 100 vistas personales",
		);
	});
});

describe("saved views: opening and unsaved changes", () => {
	it("opening a view applies its config to the address and to the request", async () => {
		const view = saved({
			config: cfg({ filter: high, sort: { field: "priority", dir: "desc" } }),
		});
		const { db, user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS, views: [view] },
		});
		await choose(user, "Sin guardar", "High priority");
		await trigger("High priority");
		expect(query(path()).get("view")).toBe("v1");
		expect(query(path()).get("f")).toBe("priority:high");
		expect(query(path()).get("sort")).toBe("priority.desc");
		await screen.findByText("Mostrando 3 de 12");
		expect(searches(db).at(-1)?.filter.conditions).toEqual(high.conditions);
		expect(screen.queryByText("Cambios sin guardar")).not.toBeInTheDocument();
	});

	it("opening a board view from the list moves to the board, keeping the view", async () => {
		const view = saved({ config: cfg({ layout: "board", filter: high }) });
		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS, views: [view] },
		});
		await choose(user, "Sin guardar", "High priority");
		await waitFor(() => expect(path()).toMatch(/^\/w\/acme\/p\/PUL\/board\?/));
		expect(query(path()).get("view")).toBe("v1");
		expect(query(path()).get("f")).toBe("priority:high");
		await trigger("High priority");
	});

	it("lists my views and the shared ones apart", async () => {
		const views = [
			saved({ id: "v1", name: "Mine" }),
			saved({ id: "v2", name: "Everyone's", shared: true }),
			saved({ id: "v3", name: "From Beto", ownerId: "u2" }),
		];
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS, views },
		});
		const menu = await openMenu(user, "Sin guardar");
		expect(within(menu).getByText("Mis vistas")).toBeInTheDocument();
		expect(within(menu).getByText("Compartidas")).toBeInTheDocument();
		expect(
			within(menu).getByRole("menuitemcheckbox", { name: "Mine" }),
		).toBeInTheDocument();
		expect(
			within(menu).getByRole("menuitemcheckbox", { name: "Everyone's" }),
		).toBeInTheDocument();
		expect(
			within(menu).queryByRole("menuitemcheckbox", { name: "From Beto" }),
		).not.toBeInTheDocument();
	});

	it("a view in the address with no other parameters is applied once on arrival", async () => {
		const { db, path } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await screen.findByText("Mostrando 3 de 12");
		expect(query(path()).get("f")).toBe("priority:high");
		expect(query(path()).get("view")).toBe("v1");
		expect(searches(db).at(-1)?.filter.conditions).toEqual(high.conditions);
	});

	it("a view in the address with changes of its own is not overwritten on arrival", async () => {
		const { path } = await renderApp(
			"/w/acme/p/PUL/list?view=v1&f=priority:low",
			{ db: { tasks: TASKS, views: [saved()] } },
		);
		expect(await screen.findByText("Cambios sin guardar")).toBeInTheDocument();
		await screen.findByText("Mostrando 3 de 12");
		expect(query(path()).get("f")).toBe("priority:low");
	});

	it("changing a filter shows 'Cambios sin guardar'; 'Guardar' sends PATCH { config }", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await screen.findByText("Mostrando 3 de 12");
		expect(screen.queryByText("Cambios sin guardar")).not.toBeInTheDocument();
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		expect(await screen.findByText("Cambios sin guardar")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/views/v1")).toHaveLength(1),
		);
		expect(calls(db, "PATCH", "/views/v1")[0]?.body).toEqual({ config: cfg() });
		await waitFor(() =>
			expect(screen.queryByText("Cambios sin guardar")).not.toBeInTheDocument(),
		);
		await trigger("High priority");
	});

	it("'Descartar' goes back to the saved config without writing anything", async () => {
		const { db, user, path } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		await screen.findByText("Cambios sin guardar");
		expect(query(path()).has("f")).toBe(false);
		await user.click(screen.getByRole("button", { name: "Descartar" }));
		await waitFor(() => expect(query(path()).get("f")).toBe("priority:high"));
		expect(screen.queryByText("Cambios sin guardar")).not.toBeInTheDocument();
		expect(query(path()).get("view")).toBe("v1");
		expect(calls(db, "PATCH", "/views/v1")).toHaveLength(0);
	});

	it("'Descartar' replaces the history entry: Back does not return to the discarded changes", async () => {
		const { user, path, back } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await waitFor(() => expect(query(path()).get("f")).toBe("priority:high"));
		await user.click(await screen.findByRole("button", { name: "Vista" }));
		await user.click(
			await screen.findByRole("menuitemcheckbox", { name: "Título" }),
		);
		await screen.findByText("Cambios sin guardar");
		expect(query(path()).get("sort")).toBe("title.asc");
		await user.click(screen.getByRole("button", { name: "Descartar" }));
		await waitFor(() => expect(query(path()).has("sort")).toBe(false));
		await back();
		expect(query(path()).has("sort")).toBe(false);
	});

	it("announces the unsaved changes in a status region that is there from the start", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await screen.findByRole("button", { name: "High priority" });
		// The count under the list is a status too (an `output`): this is the marker's own `span`.
		const status = await waitFor(() => {
			const region = document.querySelector<HTMLElement>('span[role="status"]');
			if (!region) throw new Error("the region is not there yet");
			return region;
		});
		// The view applies itself on arrival; once it has, nothing is unsaved.
		await waitFor(() => expect(status).toBeEmptyDOMElement());
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		await waitFor(() =>
			expect(status).toHaveTextContent("Cambios sin guardar"),
		);
		expect(status.isConnected).toBe(true);
	});

	it("names the picker's group 'Vistas guardadas'", async () => {
		await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await screen.findByRole("button", { name: "High priority" });
		expect(
			screen.getByRole("group", { name: "Vistas guardadas" }),
		).toContainElement(screen.getByRole("button", { name: "High priority" }));
	});

	it("compares configs, not addresses: another order of values is not a change", async () => {
		const view = saved({
			config: cfg({
				filter: {
					conditions: [
						{ field: "priority", op: "is", values: ["high", "low"] },
					],
				},
			}),
		});
		await renderApp("/w/acme/p/PUL/list?view=v1&f=priority:low,high", {
			db: { tasks: TASKS, views: [view] },
		});
		await screen.findByText("Mostrando 6 de 12");
		await trigger("High priority");
		expect(screen.queryByText("Cambios sin guardar")).not.toBeInTheDocument();
	});

	it("'Guardar como nueva…' from the strip saves the changed config as another view", async () => {
		const { db, user, path } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		await user.click(
			await screen.findByRole("button", { name: "Guardar como nueva…" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"No filters",
		);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(db.views).toHaveLength(2));
		expect(db.views[0]?.config).toEqual(cfg({ filter: high }));
		expect(db.views[1]?.config).toEqual(cfg());
		await trigger("No filters");
		expect(query(path()).get("view")).toBe(db.views[1]?.id);
	});

	it("a failed 'Guardar' says why and keeps the changes", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		db.failures["PATCH /views/v1"] = {
			status: 409,
			code: "conflict",
			message: "El proyecto está archivado",
		};
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		await user.click(await screen.findByRole("button", { name: "Guardar" }));
		expect(
			await screen.findByText("El proyecto está archivado"),
		).toBeInTheDocument();
		expect(screen.getByText("Cambios sin guardar")).toBeInTheDocument();
	});
});

describe("saved views: who may do what", () => {
	const shared = saved({ shared: true, ownerId: "u1", name: "The team's" });

	it("a guest gets no 'Guardar' on a shared view, and the server refuses a direct PATCH", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [shared], ...asGuest },
		});
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		await screen.findByText("Cambios sin guardar");
		expect(
			screen.queryByRole("button", { name: "Guardar" }),
		).not.toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Guardar como nueva…" }),
		).toBeInTheDocument();
		const reply = await fetch("/api/v1/views/v1", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Other" }),
		});
		expect(reply.status).toBe(403);
		const menu = await openMenu(user, "The team's");
		expect(
			within(menu).queryByRole("menuitem", { name: "Renombrar…" }),
		).not.toBeInTheDocument();
		expect(
			within(menu).queryByRole("menuitem", { name: "Eliminar" }),
		).not.toBeInTheDocument();
	});

	it("another member may edit and delete a shared view of the project, but not un-share it", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [shared], ...asMember },
		});
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		expect(
			await screen.findByRole("button", { name: "Guardar" }),
		).toBeInTheDocument();
		const menu = await openMenu(user, "The team's");
		expect(
			within(menu).getByRole("menuitem", { name: "Renombrar…" }),
		).toBeInTheDocument();
		expect(
			within(menu).getByRole("menuitem", { name: "Eliminar" }),
		).toBeInTheDocument();
		expect(
			within(menu).queryByRole("menuitem", { name: "Dejar de compartir" }),
		).not.toBeInTheDocument();
	});

	it("an owner who may no longer share keeps 'Eliminar' and 'Dejar de compartir', without 'Guardar' or 'Renombrar…'", async () => {
		const own = saved({ shared: true, ownerId: "u2", name: "Beto's" });
		const { db, user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [own], ...asGuest },
		});
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		await screen.findByText("Cambios sin guardar");
		expect(
			screen.queryByRole("button", { name: "Guardar" }),
		).not.toBeInTheDocument();
		const menu = await openMenu(user, "Beto's");
		expect(
			within(menu).queryByRole("menuitem", { name: "Renombrar…" }),
		).not.toBeInTheDocument();
		expect(
			within(menu).getByRole("menuitem", { name: "Dejar de compartir" }),
		).toBeInTheDocument();
		await user.click(within(menu).getByRole("menuitem", { name: "Eliminar" }));
		const dialog = await screen.findByRole("dialog", {
			name: "Eliminar la vista «Beto's»",
		});
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		await waitFor(() =>
			expect(calls(db, "DELETE", "/views/v1")).toHaveLength(1),
		);
		expect(db.views).toHaveLength(0);
	});

	it("someone else's personal view is not offered and does not open", async () => {
		const mine = saved({ id: "v9", ownerId: "u2", name: "From Beto" });
		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS, views: [mine] },
		});
		const menu = await openMenu(user, "Sin guardar");
		expect(within(menu).queryByText("From Beto")).not.toBeInTheDocument();
		expect(path()).not.toContain("view=");
	});
});

describe("saved views: rename, share and delete", () => {
	it("renames with PATCH { name }", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await choose(user, "High priority", "Renombrar…");
		const dialog = await screen.findByRole("dialog", {
			name: "Renombrar vista",
		});
		const name = within(dialog).getByRole("textbox", { name: "Nombre" });
		expect(name).toHaveValue("High priority");
		await user.clear(name);
		await user.type(name, "Urgentes");
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/views/v1")).toHaveLength(1),
		);
		expect(calls(db, "PATCH", "/views/v1")[0]?.body).toEqual({
			name: "Urgentes",
		});
		await trigger("Urgentes");
	});

	it("shares a personal view and stops sharing it (PATCH { shared })", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await choose(user, "High priority", "Compartir con quien ve este proyecto");
		await waitFor(() => expect(db.views[0]?.shared).toBe(true));
		expect(calls(db, "PATCH", "/views/v1")[0]?.body).toEqual({ shared: true });
		await choose(user, "High priority", "Dejar de compartir");
		await waitFor(() => expect(db.views[0]?.shared).toBe(false));
		expect(calls(db, "PATCH", "/views/v1")[1]?.body).toEqual({ shared: false });
	});

	it("deleting asks first; cancelling sends nothing and gives the focus back", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await choose(user, "High priority", "Eliminar");
		const dialog = await screen.findByRole("dialog", {
			name: "Eliminar la vista «High priority»",
		});
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(calls(db, "DELETE", "/views/v1")).toHaveLength(0);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "High priority" }),
			).toHaveFocus(),
		);
	});

	it("confirming sends DELETE, leaves the view, announces it and focuses the heading", async () => {
		const { db, user, path } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await choose(user, "High priority", "Eliminar");
		const dialog = await screen.findByRole("dialog", {
			name: "Eliminar la vista «High priority»",
		});
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		await waitFor(() =>
			expect(calls(db, "DELETE", "/views/v1")).toHaveLength(1),
		);
		expect(db.views).toHaveLength(0);
		await trigger("Sin guardar");
		expect(path()).not.toContain("view=");
		expect(
			await screen.findByText("Vista «High priority» eliminada"),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
		);
	});
});

describe("saved views: values that no longer exist, broken and gone views", () => {
	const missingLabel = saved({
		config: cfg({
			filter: {
				conditions: [{ field: "label", op: "is", values: ["l-gone"] }],
			},
		}),
	});

	it("a deleted label reads '(no disponible)' in the bar and a quiet notice says so", async () => {
		await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [missingLabel] },
		});
		expect(
			await screen.findByText(
				"Esta vista usa valores que ya no existen o que no puedes ver",
			),
		).toBeInTheDocument();
		expect(screen.getByText("(no disponible)")).toBeInTheDocument();
	});

	it("a guest looking at a shared view with a person they cannot see is told so, not that it was deleted", async () => {
		const sharedWithOther = saved({
			shared: true,
			ownerId: "u1",
			config: cfg({
				filter: {
					conditions: [{ field: "assignee", op: "is", values: ["u-hidden"] }],
				},
			}),
		});
		await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { ...asGuest, tasks: TASKS, views: [sharedWithOther] },
		});
		expect(
			await screen.findByText(
				"Esta vista usa valores que ya no existen o que no puedes ver",
			),
		).toBeInTheDocument();
		expect(screen.getByText("(no disponible)")).toBeInTheDocument();
		expect(screen.queryByText(/eliminado/)).not.toBeInTheDocument();
	});

	it("no notice when every value still exists", async () => {
		const view = saved({
			config: cfg({
				filter: { conditions: [{ field: "label", op: "is", values: ["l1"] }] },
			}),
		});
		await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [view], labels: [makeLabel()] },
		});
		await screen.findByText("Mostrando 0 de 12");
		expect(
			screen.queryByText(
				"Esta vista usa valores que ya no existen o que no puedes ver",
			),
		).not.toBeInTheDocument();
	});

	it("?view= of a view that does not exist says so and leaves the default view", async () => {
		const { path } = await renderApp("/w/acme/p/PUL/list?view=nope", {
			db: { tasks: TASKS },
		});
		expect(
			await screen.findByText("Esa vista ya no existe"),
		).toBeInTheDocument();
		await screen.findByText("Mostrando 12 de 12");
		expect(path()).not.toContain("view=");
		await trigger("Sin guardar");
	});

	it("?view= of somebody else's personal view looks the same as a deleted one", async () => {
		const other = saved({ id: "v9", ownerId: "u2" });
		await renderApp("/w/acme/p/PUL/list?view=v9", {
			db: { tasks: TASKS, views: [other] },
		});
		expect(
			await screen.findByText("Esa vista ya no existe"),
		).toBeInTheDocument();
	});

	it("a broken view opens with the default config and says so", async () => {
		const broken = saved({ config: { layout: "nonsense" } });
		const { path } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [broken] },
		});
		expect(
			await screen.findByText(
				"Esta vista estaba dañada y se abrió con los valores por defecto",
			),
		).toBeInTheDocument();
		await screen.findByText("Mostrando 12 de 12");
		expect(query(path()).get("view")).toBe("v1");
		expect(screen.queryByText("Cambios sin guardar")).not.toBeInTheDocument();
	});

	it("a shared view that says 'yo' shows each person their own tasks (the request says 'me')", async () => {
		const mine = saved({
			shared: true,
			name: "Mis tareas",
			config: cfg({
				filter: {
					conditions: [{ field: "assignee", op: "is", values: ["me"] }],
				},
			}),
		});
		const { db } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [mine], ...asMember },
		});
		await screen.findByText("Mostrando 1 de 12");
		expect(await screen.findByText("Task 3")).toBeInTheDocument();
		expect(screen.queryByText("Task 1")).not.toBeInTheDocument();
		expect(searches(db).at(-1)?.filter.conditions).toEqual([
			{ field: "assignee", op: "is", values: ["me"] },
		]);
		expect(JSON.stringify(searches(db))).not.toContain('"u2"');
	});
});

describe("saved views: archived project", () => {
	const OLD_TASK = makeTask({
		number: 1,
		projectId: "p3",
		ref: "OLD-1",
		statusId: "p3-s1",
		priority: "high",
	});
	const oldView = saved({
		projectId: "p3",
		config: cfg({ filter: high }),
	});

	it("hides save, save-as, rename and share, and keeps delete", async () => {
		const { user } = await renderApp("/w/acme/p/OLD/list?view=v1", {
			db: {
				statuses: [...makeStatuses("p1"), ...makeStatuses("p3")],
				tasks: [OLD_TASK],
				views: [oldView],
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		await screen.findByText("Cambios sin guardar");
		expect(
			screen.queryByRole("button", { name: "Guardar" }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Guardar como nueva…" }),
		).not.toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Descartar" }),
		).toBeInTheDocument();
		const menu = await openMenu(user, "High priority");
		expect(
			within(menu).queryByRole("menuitem", { name: "Guardar como nueva…" }),
		).not.toBeInTheDocument();
		expect(
			within(menu).queryByRole("menuitem", { name: "Renombrar…" }),
		).not.toBeInTheDocument();
		expect(
			within(menu).queryByRole("menuitem", { name: /Compartir con/ }),
		).not.toBeInTheDocument();
		expect(
			within(menu).getByRole("menuitem", { name: "Eliminar" }),
		).toBeInTheDocument();
	});
});

describe("saved views: shared views in the sidebar", () => {
	const many = Array.from({ length: 7 }, (_, i) =>
		saved({
			id: `s${i + 1}`,
			name: `Shared ${i + 1}`,
			shared: true,
			config: cfg({ filter: high }),
		}),
	);
	const others = [
		saved({ id: "x1", name: "Hidden personal", ownerId: "u2" }),
		saved({ id: "x2", name: "Of operations", projectId: "p2", shared: true }),
	];

	it("lists up to five under the open project and 'Ver todas' shows the rest", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS, views: [...many, ...others] },
		});
		const nav = await screen.findByRole("list", {
			name: "Vistas compartidas de Ocicat",
		});
		await waitFor(() =>
			expect(within(nav).getAllByRole("link")).toHaveLength(5),
		);
		expect(within(nav).queryByText("Of operations")).not.toBeInTheDocument();
		expect(within(nav).queryByText("Hidden personal")).not.toBeInTheDocument();
		await user.click(
			within(nav).getByRole("button", { name: "Ver todas (7)" }),
		);
		expect(within(nav).getAllByRole("link")).toHaveLength(7);
		await user.click(within(nav).getByRole("link", { name: "Shared 7" }));
		await waitFor(() => expect(query(path()).get("view")).toBe("s7"));
		expect(query(path()).get("f")).toBe("priority:high");
		await trigger("Shared 7");
	});

	it("shows none away from a project, and the other project's own", async () => {
		const { go } = await renderApp("/w/acme", {
			db: { tasks: TASKS, views: [...many, ...others] },
		});
		await screen.findByRole("link", { name: "Operations" });
		expect(
			screen.queryByRole("list", { name: /Vistas compartidas/ }),
		).not.toBeInTheDocument();
		await go("/w/acme/p/OPS/list");
		expect(
			await screen.findByRole("list", {
				name: "Vistas compartidas de Operations",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "Of operations" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("link", { name: "Shared 1" }),
		).not.toBeInTheDocument();
	});
});

const SCOPE_DEFAULTS = cfg({ groupBy: "project" });
const scopeWorkspace = makeWorkspace();

function Harness({ guest = false }: { guest?: boolean }) {
	const view = useViewState(SCOPE_DEFAULTS);
	const location = useLocation();
	return (
		<ShellContext.Provider
			value={{
				me: { user: makeMeUser(), workspaces: [] },
				workspace: scopeWorkspace,
				role: guest ? "guest" : "admin",
				isAdmin: !guest,
				isGuest: guest,
				canCreateProjects: !guest,
				asInstanceAdmin: false,
			}}
		>
			<ViewPicker
				scope={{
					workspace: scopeWorkspace,
					statuses: [],
					people: [],
					labels: [],
					projects: [],
				}}
				view={view}
				ready
			/>
			<output data-testid="where">{location.pathname + location.search}</output>
		</ShellContext.Provider>
	);
}

describe("saved views: the picker takes its scope as a prop", () => {
	async function mount(over: Partial<FakeDb>, guest = false) {
		await activateLocale("es");
		const db = installFakeApi(over);
		const user = userEvent.setup();
		render(
			<Providers>
				<MemoryRouter initialEntries={["/w/acme/tasks"]}>
					<Routes>
						<Route path="*" element={<Harness guest={guest} />} />
					</Routes>
				</MemoryRouter>
			</Providers>,
		);
		return {
			db,
			user,
			where: () => screen.getByTestId("where").textContent ?? "",
		};
	}

	it("lists the workspace's views (no project) and saves with projectId null", async () => {
		const { db, user } = await mount({
			views: [
				saved({
					projectId: null,
					name: "Of the whole workspace",
					shared: true,
				}),
			],
		});
		await trigger("Sin guardar");
		expect(db.reads).toContain("/workspaces/w1/views");
		await choose(user, "Sin guardar", "Guardar como nueva…");
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		expect(
			within(dialog).getByRole("checkbox", {
				name: /Compartir con todo el espacio/,
			}),
		).toBeInTheDocument();
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"Mine",
		);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(calls(db, "POST", "/workspaces/w1/views")).toHaveLength(1),
		);
		expect(calls(db, "POST", "/workspaces/w1/views")[0]?.body).toMatchObject({
			projectId: null,
			name: "Mine",
		});
	});

	it("a stored board layout is ignored: it stays a list and is not 'changed'", async () => {
		const view = saved({
			projectId: null,
			name: "With a board",
			config: cfg({ layout: "board", groupBy: "project" }),
		});
		const { user, where } = await mount({ views: [view] });
		await choose(user, "Sin guardar", "With a board");
		await trigger("With a board");
		expect(where()).toContain("view=v1");
		expect(where().startsWith("/w/acme/tasks")).toBe(true);
		expect(screen.queryByText("Cambios sin guardar")).not.toBeInTheDocument();
	});
});

describe("saved views: accessibility", () => {
	it("the page with the strip, and the save dialog, have no violations", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: { tasks: TASKS, views: [saved()] },
		});
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		await screen.findByText("Cambios sin guardar");
		await expectNoA11yViolations();
		await user.click(
			screen.getByRole("button", { name: "Guardar como nueva…" }),
		);
		await screen.findByRole("dialog", { name: "Guardar vista" });
		await expectNoA11yViolations();
	});
});
