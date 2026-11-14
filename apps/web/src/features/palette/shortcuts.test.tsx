import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { ariaKeys, formatKeys } from "../../ui/shortcutKeys";
import { SHORTCUTS, setShortcutsEnabled, shortcutsEnabled } from "./shortcuts";
import { SEQUENCE_MS } from "./useShortcuts";

const tasks = (): TaskSummaryDTO[] => [
	makeTask({ number: 1, title: "Preparar el lanzamiento" }),
	makeTask({ number: 2, title: "Escribir las notas" }),
	makeTask({ number: 3, title: "Revisar precios", statusId: "p1-s2" }),
];
const carla = makeUser({ id: "u3", name: "Carla Gil", email: "c@example.com" });
const asCarla = {
	users: [makeUser(), makeUser({ id: "u2", name: "Beto Ruiz" }), carla],
	members: {
		w1: [
			makeMember(makeUser(), "admin"),
			makeMember(makeUser({ id: "u2", name: "Beto Ruiz" }), "member"),
			makeMember(carla, "guest"),
		],
	},
	statuses: makeStatuses("p1"),
	session: "u3",
	guestGrants: ["p1"],
};

const LIST = "/w/acme/p/PUL/list";
const BOARD = "/w/acme/p/PUL/board";
const open = (route = LIST, extra = {}) =>
	renderApp(route, { db: { tasks: tasks(), ...extra } });

const rowLink = (title: string) =>
	screen.findByRole("link", { name: title, hidden: true });

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the shortcut table", () => {
	it("has one entry per id, every scope, and the keys the product promises", () => {
		const ids = SHORTCUTS.map((s) => s.id);
		expect(new Set(ids).size).toBe(ids.length);
		const keys = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s.keys]));
		expect(keys).toMatchObject({
			palette: "mod+k",
			help: "?",
			"new-task": "c",
			"focus-search": "/",
			"add-filter": "f",
			"go-projects": "g p",
			"go-my": "g m",
			"go-all": "g t",
			"go-board": "g b",
			"go-list": "g l",
			next: "j",
			prev: "k",
			move: "m",
			status: "s",
			assign: "a",
			priority: "p",
			labels: "l",
			due: "d",
		});
		expect(new Set(SHORTCUTS.map((s) => s.scope))).toEqual(
			new Set(["global", "list", "board", "task"]),
		);
	});

	it("shows keys the way the platform writes them", () => {
		expect(formatKeys("mod+k", true)).toBe("⌘K");
		expect(formatKeys("mod+k", false)).toBe("Ctrl K");
		expect(formatKeys("g p", false)).toBe("G P");
		expect(formatKeys("?", false)).toBe("?");
		expect(ariaKeys("mod+k", true)).toBe("Meta+K");
		expect(ariaKeys("mod+k", false)).toBe("Control+K");
		expect(ariaKeys("g p", false)).toBe("G P");
	});

	it("keeps the switch for the session when the browser refuses to store it", () => {
		const spy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(() => {
				throw new Error("quota");
			});
		setShortcutsEnabled(false);
		expect(shortcutsEnabled()).toBe(false);
		spy.mockRestore();
		setShortcutsEnabled(true);
		expect(shortcutsEnabled()).toBe(true);
	});

	it("is on by default and remembers the switch", () => {
		expect(shortcutsEnabled()).toBe(true);
		setShortcutsEnabled(false);
		expect(shortcutsEnabled()).toBe(false);
		expect(localStorage.getItem("pulso.shortcuts")).toBe("off");
		setShortcutsEnabled(true);
		expect(shortcutsEnabled()).toBe(true);
	});
});

describe("single-key shortcuts", () => {
	it("c opens the new task dialog of the open project", async () => {
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("c");
		expect(
			await screen.findByRole("dialog", { name: "Nueva tarea" }),
		).toBeInTheDocument();
	});

	it("c outside a project asks which project first", async () => {
		const { user } = await open("/w/acme");
		await screen.findByRole("heading", { level: 1 });
		await user.keyboard("c");
		const choose = await screen.findByRole("dialog", {
			name: "¿En qué proyecto?",
		});
		await user.click(
			within(choose).getByRole("button", { name: /Operaciones/ }),
		);
		expect(
			await screen.findByRole("dialog", { name: "Nueva tarea" }),
		).toBeInTheDocument();
	});

	it("c types a c in the comment field and in the search box", async () => {
		const { user } = await open("/w/acme/t/PUL-1");
		const field = await screen.findByRole("textbox", { name: "Comentario" });
		await user.click(field);
		await user.keyboard("c");
		expect(field).toHaveValue("c");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("does nothing while an input method is composing", async () => {
		await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		fireEvent.keyDown(document.body, { key: "c", isComposing: true });
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("does nothing with Ctrl, Alt or Meta held", async () => {
		await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		for (const mods of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }])
			fireEvent.keyDown(document.body, { key: "c", ...mods });
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("is silent when turned off, and the palette still opens", async () => {
		setShortcutsEnabled(false);
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("c");
		expect(screen.queryByRole("dialog")).toBeNull();
		await user.keyboard("{Control>}k{/Control}");
		expect(
			await screen.findByRole("dialog", { name: "Paleta de comandos" }),
		).toBeInTheDocument();
	});

	it("g then p, m and t go to the projects, my tasks and all tasks", async () => {
		const { user, path } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("gp");
		await waitFor(() => expect(path()).toBe("/w/acme"));
		await user.keyboard("gm");
		await waitFor(() => expect(path()).toBe("/w/acme/my"));
		await user.keyboard("gt");
		await waitFor(() => expect(path()).toBe("/w/acme/tasks"));
	});

	it("g, a pause longer than a second, then p does not go anywhere", async () => {
		// The clock moves by hand: the pause is exactly what the test says, however busy the machine is.
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			const { path } = await open();
			await screen.findByRole("link", { name: "Preparar el lanzamiento" });
			fireEvent.keyDown(document.body, { key: "g" });
			act(() => {
				vi.advanceTimersByTime(SEQUENCE_MS + 200);
			});
			fireEvent.keyDown(document.body, { key: "p" });
			expect(path()).toBe(LIST);
			// Inside the window the same two keys do go.
			fireEvent.keyDown(document.body, { key: "g" });
			act(() => {
				vi.advanceTimersByTime(SEQUENCE_MS - 200);
			});
			fireEvent.keyDown(document.body, { key: "p" });
			await waitFor(() => expect(path()).toBe("/w/acme"));
		} finally {
			vi.useRealTimers();
		}
	});

	it("g b and g l switch between the board and the list of the open project", async () => {
		const { user, path } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("gb");
		await waitFor(() => expect(path()).toBe(BOARD));
		await screen.findByRole("region", { name: "Tablero de tareas" });
		await user.keyboard("gl");
		await waitFor(() => expect(path()).toBe(LIST));
	});

	it("/ goes to the filter text and f opens Añadir filtro", async () => {
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("/");
		expect(
			screen.getByRole("searchbox", { name: "Buscar en las tareas" }),
		).toHaveFocus();
		// The slash was not typed into the field.
		expect(
			screen.getByRole("searchbox", { name: "Buscar en las tareas" }),
		).toHaveValue("");
		await user.keyboard("{Escape}");
		(document.activeElement as HTMLElement).blur();
		await user.keyboard("f");
		expect(await screen.findByRole("menu")).toBeInTheDocument();
	});

	it("j and k move between rows; m opens the Mover menu of the focused one", async () => {
		const { user } = await open();
		const first = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		first.focus();
		await user.keyboard("j");
		expect(await rowLink("Escribir las notas")).toHaveFocus();
		await user.keyboard("k");
		expect(first).toHaveFocus();
		await user.keyboard("m");
		const menu = await screen.findByRole("menu");
		expect(within(menu).getByText("Mover a")).toBeInTheDocument();
	});

	it("j and k also walk the cards of the board", async () => {
		const { user } = await open(BOARD);
		const first = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		first.focus();
		await user.keyboard("j");
		// A card that can be dragged takes the focus itself (Space lifts it).
		const second = await rowLink("Escribir las notas");
		expect(second.closest("li")).toHaveFocus();
		await user.keyboard("m");
		expect(await screen.findByRole("menu")).toBeInTheDocument();
	});

	it("nothing fires while a card is being dragged", async () => {
		const { user } = await open(BOARD);
		const first = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		first.focus();
		const copy = document.createElement("div");
		copy.dataset.overlay = "t1";
		document.body.append(copy);
		await user.keyboard("j");
		expect(first).toHaveFocus();
		await user.keyboard("c");
		expect(screen.queryByRole("dialog")).toBeNull();
		copy.remove();
	});

	it("is blocked under a modal dialog, but the task shortcuts work in the side panel", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const panel = await screen.findByRole("dialog");
		expect(panel).toHaveAttribute("data-shortcut-scope", "task");
		await within(panel).findByRole("heading", {
			level: 2,
			name: "Preparar el lanzamiento",
		});
		// A list shortcut does not reach the rows behind the panel.
		await user.keyboard("j");
		expect(screen.queryByRole("menu")).toBeNull();
		await user.keyboard("p");
		expect(await screen.findByRole("listbox")).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
		// With the focus on the panel itself, a letter is a shortcut: "d" goes to the due date.
		panel.focus();
		await user.keyboard("d");
		expect(within(panel).getByLabelText(/^Fecha límite/)).toHaveFocus();
	});

	it("s, a and l in the panel open their pickers", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const panel = await screen.findByRole("dialog");
		await within(panel).findByRole("heading", {
			level: 2,
			name: "Preparar el lanzamiento",
		});
		await user.keyboard("s");
		expect(await screen.findByRole("listbox")).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
		panel.focus();
		await user.keyboard("l");
		expect(
			await screen.findByRole("textbox", { name: "Buscar etiquetas" }),
		).toBeInTheDocument();
	});

	it("keeps working after a value was chosen: s, choose, then p and s again, nothing typed ahead", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const panel = await screen.findByRole("dialog");
		await within(panel).findByRole("heading", {
			level: 2,
			name: "Preparar el lanzamiento",
		});
		await user.keyboard("s");
		await user.click(await screen.findByRole("option", { name: "En curso" }));
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
		const status = within(panel).getByRole("combobox", { name: "Estado" });
		await waitFor(() => expect(status).toHaveTextContent("En curso"));
		expect(status).toHaveFocus();
		// "p" on the focused select would type ahead to "Por hacer": it opens the priority instead.
		await user.keyboard("p");
		expect(await screen.findByRole("listbox")).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
		expect(status).toHaveTextContent("En curso");
		(status as HTMLElement).focus();
		await user.keyboard("s");
		expect(await screen.findByRole("listbox")).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
		expect(status).toHaveTextContent("En curso");
	});

	it("the fields of a task show the key that reaches them and declare it", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const panel = await screen.findByRole("dialog");
		const status = await within(panel).findByRole("combobox", {
			name: "Estado",
		});
		expect(status).toHaveAttribute("aria-keyshortcuts", "S");
		expect(
			within(panel).getByRole("combobox", { name: "Prioridad" }),
		).toHaveAttribute("aria-keyshortcuts", "P");
		expect(within(panel).getByLabelText(/^Fecha límite/)).toHaveAttribute(
			"aria-keyshortcuts",
			"D",
		);
		const props = panel.querySelector("[data-property=labels]") as HTMLElement;
		expect(props.querySelector("button")).toHaveAttribute(
			"aria-keyshortcuts",
			"L",
		);
		expect(within(props).getByText("L")).toBeInTheDocument();
	});

	it("s on a focused row opens the panel on the status", async () => {
		const { user, path } = await open();
		const first = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		first.focus();
		await user.keyboard("s");
		expect(await screen.findByRole("listbox")).toBeInTheDocument();
		expect(path()).toBe(`${LIST}?peek=PUL-1`);
	});

	it("a guest gets no new task from c", async () => {
		const { user } = await open(LIST, asCarla);
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("c");
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});

describe("help dialog", () => {
	it("opens with ? typed as Shift plus the key of a Spanish layout", async () => {
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("{Shift>}'{/Shift}");
		expect(screen.queryByRole("dialog")).toBeNull();
		fireEvent.keyDown(document.body, {
			key: "?",
			code: "Quote",
			shiftKey: true,
		});
		expect(
			await screen.findByRole("dialog", { name: "Atajos de teclado" }),
		).toBeInTheDocument();
	});

	it("? lists the shortcuts by area and has the switch for single keys", async () => {
		const { user } = await open();
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		await user.keyboard("?");
		const dialog = await screen.findByRole("dialog", {
			name: "Atajos de teclado",
		});
		for (const name of ["General", "Listas y tablero", "Una tarea"])
			expect(within(dialog).getByRole("heading", { name })).toBeInTheDocument();
		expect(within(dialog).getByText("Nueva tarea")).toBeInTheDocument();
		expect(within(dialog).getByText("Ctrl K")).toBeInTheDocument();
		const toggle = within(dialog).getByRole("switch", {
			name: "Atajos de una tecla",
		});
		expect(toggle).toBeChecked();
		await user.click(toggle);
		expect(toggle).not.toBeChecked();
		expect(shortcutsEnabled()).toBe(false);
		await expectNoA11yViolations();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await user.keyboard("c");
		expect(screen.queryByRole("dialog")).toBeNull();
		// The help is still reachable from the palette, which never goes off.
		await user.keyboard("{Control>}k{/Control}");
		expect(
			await screen.findByRole("dialog", { name: "Paleta de comandos" }),
		).toBeInTheDocument();
	});
});

describe("hints in menus", () => {
	it("the Mover menu shows M, and declares it", async () => {
		const { user } = await open(BOARD);
		const button = await screen.findAllByRole("button", {
			name: "Mover PUL-1",
		});
		expect(button[0]).toHaveAttribute("aria-keyshortcuts", "M");
		await user.click(button[0] as HTMLElement);
		const menu = await screen.findByRole("menu");
		const hint = within(menu).getByText("M");
		expect(hint.closest("[data-shortcut-hint]") ?? hint).toBeTruthy();
		expect(within(menu).getByText("Mover a")).toBeInTheDocument();
	});

	it("the account menu shows the keys of the palette and of the help", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("button", { name: /Menú de Ana Pérez/ }),
		);
		const menu = await screen.findByRole("menu");
		const palette = within(menu).getByRole("menuitem", {
			name: /Buscar y comandos/,
		});
		expect(palette).toHaveAttribute("aria-keyshortcuts", "Control+K");
		expect(within(palette).getByText("Ctrl K")).toBeInTheDocument();
		const help = within(menu).getByRole("menuitem", {
			name: /Atajos de teclado/,
		});
		expect(help).toHaveAttribute("aria-keyshortcuts", "?");
		expect(within(help).getByText("?")).toBeInTheDocument();
		await user.click(help);
		expect(
			await screen.findByRole("dialog", { name: "Atajos de teclado" }),
		).toBeInTheDocument();
	});

	it("uses ⌘ on a Mac", async () => {
		vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
		const { user } = await open();
		await user.click(
			await screen.findByRole("button", { name: /Menú de Ana Pérez/ }),
		);
		const menu = await screen.findByRole("menu");
		expect(within(menu).getByText("⌘K")).toBeInTheDocument();
		act(() => {});
	});
});
