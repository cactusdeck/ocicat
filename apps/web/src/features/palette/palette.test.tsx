import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const tasks = (): TaskSummaryDTO[] => [
	makeTask({ number: 1, title: "Preparar el lanzamiento" }),
	makeTask({ number: 2, title: "Escribir tablas de precios" }),
	makeTask({
		id: "o1",
		ref: "OPS-1",
		number: 1,
		projectId: "p2",
		statusId: "p2-s1",
		title: "Contratar proveedor",
	}),
];
const carla = makeUser({ id: "u3", name: "Carla Gil", email: "c@example.com" });
const guestDb = {
	users: [makeUser(), makeUser({ id: "u2", name: "Beto Ruiz" }), carla],
	members: {
		w1: [
			makeMember(makeUser(), "admin"),
			makeMember(makeUser({ id: "u2", name: "Beto Ruiz" }), "member"),
			makeMember(carla, "guest"),
		],
	},
	statuses: [...makeStatuses("p1"), ...makeStatuses("p2")],
	session: "u3",
	guestGrants: ["p1"],
};

const LIST = "/w/acme/p/PUL/list";
const open = (route = LIST, extra = {}) =>
	renderApp(route, {
		db: {
			tasks: tasks(),
			statuses: [...makeStatuses("p1"), ...makeStatuses("p2")],
			...extra,
		},
	});
const palette = () =>
	screen.findByRole("dialog", { name: "Paleta de comandos" });
const field = (dialog: HTMLElement) => within(dialog).getByRole("combobox");

afterEach(() => vi.restoreAllMocks());

describe("command palette", () => {
	it("opens with Ctrl K from the list, shows context actions and navigation, and Escape gives the focus back", async () => {
		const { user } = await open();
		const link = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		link.focus();
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		expect(field(dialog)).toHaveFocus();
		for (const name of [
			"Nueva tarea",
			"Ir al tablero",
			"Ir a Mis tareas",
			"Ir a Todas las tareas",
		])
			expect(
				within(dialog).getByRole("option", { name: new RegExp(name) }),
			).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(link).toHaveFocus();
	});

	it("follows the combobox pattern: active option by aria-activedescendant, arrows move it", async () => {
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		const input = field(dialog);
		expect(input).toHaveAttribute("aria-expanded", "true");
		const listbox = within(dialog).getByRole("listbox");
		expect(input).toHaveAttribute("aria-controls", listbox.id);
		const first = within(listbox).getAllByRole("option")[0] as HTMLElement;
		expect(input).toHaveAttribute("aria-activedescendant", first.id);
		expect(first).toHaveAttribute("aria-selected", "true");
		await user.keyboard("{ArrowDown}");
		const second = within(listbox).getAllByRole("option")[1] as HTMLElement;
		expect(input).toHaveAttribute("aria-activedescendant", second.id);
		await user.keyboard("{ArrowUp}");
		expect(input).toHaveAttribute("aria-activedescendant", first.id);
	});

	it("opens with the Meta key on a Mac, and not with Ctrl", async () => {
		vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		expect(screen.queryByRole("dialog")).toBeNull();
		await user.keyboard("{Meta>}k{/Meta}");
		await palette();
	});

	it("opens over the side panel", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		await screen.findByRole("dialog");
		await user.keyboard("{Control>}k{/Control}");
		await palette();
	});

	it("opens from a settings page", async () => {
		const { user } = await open("/w/acme/settings/members");
		await screen.findByRole("heading", { level: 1 });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		expect(
			within(dialog).getByRole("option", { name: /Etiquetas/ }),
		).toBeInTheDocument();
	});

	it("typing 'tabl' and Enter goes to the board", async () => {
		const { user, path } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		await user.type(field(dialog), "tabl");
		await user.keyboard("{Enter}");
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/board"));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("typing a reference offers that task first and Enter opens it", async () => {
		const { user, path } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		await user.type(field(dialog), "PUL-1");
		const option = await within(dialog).findByRole("option", {
			name: /Preparar el lanzamiento/,
		});
		expect(within(dialog).getAllByRole("option")[0]).toBe(option);
		expect(within(option).getByText("PUL-1")).toBeInTheDocument();
		await user.keyboard("{Enter}");
		await waitFor(() => expect(path()).toBe("/w/acme/t/PUL-1"));
	});

	it("never opens a task of an older text: Enter while the new text is still waiting", async () => {
		const { user, path } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		await user.type(field(dialog), "PUL-1");
		await within(dialog).findByRole("option", {
			name: /Preparar el lanzamiento/,
		});
		await user.type(field(dialog), "2");
		// Within the 250 ms: the old task is not offered and Enter does not open it.
		expect(
			within(dialog).queryByRole("option", { name: /Preparar el lanzamiento/ }),
		).toBeNull();
		await user.keyboard("{Enter}");
		await new Promise((r) => setTimeout(r, 400));
		expect(path()).toBe(LIST);
		expect(
			within(dialog).queryByRole("option", { name: /Preparar el lanzamiento/ }),
		).toBeNull();
	});

	it("searches the tasks of the workspace by words, with their project", async () => {
		const { user, db } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		await user.type(field(dialog), "proveedor");
		const option = await within(dialog).findByRole("option", {
			name: /Contratar proveedor/,
		});
		expect(within(option).getByText("Operaciones")).toBeInTheDocument();
		const bodies = db.calls
			.filter((c) => c.path === "/workspaces/w1/tasks/search")
			.map((c) => c.body as { projectId?: string; filter: { q?: string } });
		expect(bodies.at(-1)?.projectId).toBeUndefined();
		expect(bodies.at(-1)?.filter.q).toBe("proveedor");
		// Typing fast sends one request, not one per key.
		expect(bodies.filter((b) => b.filter.q !== undefined).length).toBe(1);
	});

	it("filters commands, finds projects and runs them", async () => {
		const { user, path } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		await user.type(field(dialog), "operac");
		await user.click(
			await within(dialog).findByRole("option", { name: /Operaciones/ }),
		);
		await waitFor(() => expect(path()).toMatch(/^\/w\/acme\/p\/OPS/));
	});

	it("changes the theme from the palette", async () => {
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		await user.type(field(dialog), "tema oscuro");
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(document.documentElement.dataset.theme).toBe("dark"),
		);
	});

	it("lists only what a guest can do", async () => {
		const { user } = await open(LIST, guestDb);
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		expect(
			within(dialog).queryByRole("option", { name: /Nueva tarea/ }),
		).toBeNull();
		expect(
			within(dialog).queryByRole("option", { name: /Miembros/ }),
		).toBeNull();
		expect(
			within(dialog).queryByRole("option", { name: /Ajustes del espacio/ }),
		).toBeNull();
		expect(
			within(dialog).getByRole("option", { name: /Ir al tablero/ }),
		).toBeInTheDocument();
		await user.type(field(dialog), "Nueva");
		expect(
			within(dialog).queryByRole("option", { name: /Nueva tarea/ }),
		).toBeNull();
		await user.clear(field(dialog));
		await user.type(field(dialog), "Operaciones");
		await waitFor(() =>
			expect(
				within(dialog).queryByRole("option", { name: /Operaciones/ }),
			).toBeNull(),
		);
	});

	it("says so when nothing matches", async () => {
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		await user.type(field(dialog), "zzzqqq");
		expect(
			await within(dialog).findByText("Nada coincide con «zzzqqq»"),
		).toBeInTheDocument();
	});

	it("does not open over a confirmation dialog", async () => {
		const view = {
			id: "v1",
			workspaceId: "w1",
			projectId: "p1",
			ownerId: "u1",
			name: "Mis cosas",
			shared: false,
			config: {
				layout: "list",
				filter: { conditions: [] },
				sort: { field: "rank", dir: "asc" },
				groupBy: "status",
			},
			createdAt: 1,
			updatedAt: 1,
		};
		const { user } = await open(`${LIST}?view=v1`, { views: [view] });
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.click(await screen.findByRole("button", { name: "Mis cosas" }));
		await user.click(await screen.findByRole("menuitem", { name: "Eliminar" }));
		const confirm = await screen.findByRole("dialog", {
			name: /Eliminar la vista/,
		});
		expect(confirm).toHaveAttribute("data-confirm");
		await user.keyboard("{Control>}k{/Control}");
		expect(
			screen.queryByRole("dialog", { name: "Paleta de comandos" }),
		).toBeNull();
		expect(screen.getAllByRole("dialog")).toHaveLength(1);
	});

	it("has no accessibility violations", async () => {
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Control>}k{/Control}");
		const dialog = await palette();
		await user.type(field(dialog), "pul");
		await within(dialog).findAllByRole("option");
		await expectNoA11yViolations();
	});
});
