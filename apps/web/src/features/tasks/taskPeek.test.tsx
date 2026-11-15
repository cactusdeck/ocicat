import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { makeTask } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const TODO = "p1-s1";
const DOING = "p1-s2";
const tasks = (): TaskSummaryDTO[] => [
	makeTask({ number: 1, title: "Preparar el lanzamiento" }),
	makeTask({ number: 2, title: "Escribir las notas" }),
	makeTask({ number: 3, title: "Revisar precios", statusId: DOING }),
];
const query = (path: string) => new URLSearchParams(path.split("?")[1] ?? "");

/** The rows and cards sit behind the panel while it is open: they are hidden from the tree. */
const rowLink = (title: string) =>
	screen.findByRole("link", { name: title, hidden: true });
const panel = () => screen.findByRole("dialog");
/** The dimmed area around the panel: a click there is a click outside it. */
const outside = () =>
	document.querySelector<HTMLElement>('[class*="overlay"]') as HTMLElement;

describe.each([
	["list", "/w/acme/p/PUL/list"],
	["board", "/w/acme/p/PUL/board"],
])("task side panel over the %s", (_name, base) => {
	const open = (search = "") =>
		renderApp(`${base}${search}`, { db: { tasks: tasks() } });

	it("opens with a click on the task, keeps the link to the page and shows the title in an h2", async () => {
		const { user, path } = await open();
		const link = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		expect(link).toHaveAttribute("href", "/w/acme/t/PUL-1");
		await user.click(link);
		const dialog = await panel();
		expect(path()).toBe(`${base}?peek=PUL-1`);
		expect(
			await within(dialog).findByRole("heading", {
				level: 2,
				name: "Preparar el lanzamiento",
			}),
		).toBeInTheDocument();
		// One h1 per page: the panel adds none.
		expect(within(dialog).queryByRole("heading", { level: 1 })).toBeNull();
		expect(dialog).toHaveAttribute("data-shortcut-scope", "task");
		expect(
			within(dialog).getByRole("link", { name: "Abrir página completa" }),
		).toHaveAttribute("href", "/w/acme/t/PUL-1");
		expect(
			within(dialog).getAllByRole("button", { name: "Cerrar" }).length,
		).toBeGreaterThan(0);
	});

	it("opens with Enter on the focused link", async () => {
		const { user, path } = await open();
		const link = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		link.focus();
		await user.keyboard("{Enter}");
		await panel();
		expect(path()).toBe(`${base}?peek=PUL-1`);
	});

	it("leaves Ctrl, Meta and middle clicks to the browser (the full page)", async () => {
		const { path } = await open();
		const link = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		// What the browser would do with the click is not wanted here (jsdom cannot navigate).
		const stop = (e: Event) => e.preventDefault();
		document.addEventListener("click", stop);
		document.addEventListener("auxclick", stop);
		try {
			for (const init of [
				{ ctrlKey: true },
				{ metaKey: true },
				{ shiftKey: true },
			]) {
				link.dispatchEvent(
					new MouseEvent("click", { bubbles: true, cancelable: true, ...init }),
				);
			}
			link.dispatchEvent(
				new MouseEvent("auxclick", {
					bubbles: true,
					cancelable: true,
					button: 1,
				}),
			);
		} finally {
			document.removeEventListener("click", stop);
			document.removeEventListener("auxclick", stop);
		}
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(path()).toBe(base);
	});

	it("closes with Escape, takes only peek out of the address and gives the focus back", async () => {
		const { user, path } = await open("?f=priority:none");
		const link = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		await user.click(link);
		await panel();
		expect(query(path()).get("f")).toBe("priority:none");
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(query(path()).get("f")).toBe("priority:none");
		expect(query(path()).has("peek")).toBe(false);
		await waitFor(() =>
			expect(
				screen.getByRole("link", { name: "Preparar el lanzamiento" }),
			).toHaveFocus(),
		);
	});

	it("closes with Back, and with the Close button", async () => {
		const { user, path, back } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Escribir las notas" }),
		);
		await panel();
		await back();
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(path()).toBe(base);
		await user.click(
			await screen.findByRole("link", { name: "Escribir las notas" }),
		);
		const dialog = await panel();
		await user.click(
			within(dialog).getAllByRole("button", {
				name: "Cerrar",
			})[0] as HTMLElement,
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(path()).toBe(base);
	});

	it("opens from a deep link, and closing it stays in the app", async () => {
		const { user, path } = await open("?peek=PUL-2");
		const dialog = await panel();
		expect(
			await within(dialog).findByRole("heading", {
				level: 2,
				name: "Escribir las notas",
			}),
		).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(path()).toBe(base);
		expect(
			await screen.findByRole("link", { name: "Escribir las notas" }),
		).toBeInTheDocument();
	});

	it("says it cannot find a reference that does not exist, and the view carries on", async () => {
		const { user, path } = await open("?peek=NOPE-1");
		const dialog = await panel();
		expect(
			await within(dialog).findByRole("heading", {
				level: 2,
				name: "No encontramos esa tarea",
			}),
		).toBeInTheDocument();
		expect(
			await screen.findByRole("link", {
				name: "Preparar el lanzamiento",
				hidden: true,
			}),
		).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(path()).toBe(base);
	});

	it("shows a change made in the panel in the view behind it, without reloading", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("button", { name: "Editar título" }),
		);
		const input = await within(dialog).findByRole("textbox", {
			name: "Título",
		});
		await user.clear(input);
		await user.type(input, "Preparar la salida{Enter}");
		expect(await rowLink("Preparar la salida")).toBeInTheDocument();
	});

	it("moves the task to another status when it is changed in the panel", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Estado" }),
		);
		await user.click(await screen.findByRole("option", { name: "En curso" }));
		await waitFor(() =>
			expect(db.tasks.find((x) => x.id === "t1")?.statusId).toBe(DOING),
		);
		const home = (await rowLink("Preparar el lanzamiento")).closest("section");
		await waitFor(() =>
			expect(
				(
					screen
						.getByRole("link", {
							name: "Preparar el lanzamiento",
							hidden: true,
						})
						.closest("section") as HTMLElement
				).textContent,
			).toContain("Revisar precios"),
		);
		expect(home).not.toBeNull();
		// The task left "Por hacer" and sits with the other one in progress.
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() =>
			expect(
				screen.getByRole("link", { name: "Preparar el lanzamiento" }),
			).toHaveFocus(),
		);
	});

	it("keeps the focus in the panel while the task moves behind it", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await panel();
		const status = await within(dialog).findByRole("combobox", {
			name: "Estado",
		});
		await user.click(status);
		await user.click(await screen.findByRole("option", { name: "En curso" }));
		await waitFor(() => expect(status).toHaveTextContent("En curso"));
		await waitFor(() =>
			expect(dialog.contains(document.activeElement)).toBe(true),
		);
	});

	it("goes to a neighbour when the task is gone from the view on close", async () => {
		const { user } = await renderApp(`${base}?f=status:${TODO}`, {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Estado" }),
		);
		await user.click(await screen.findByRole("option", { name: "En curso" }));
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		// "Preparar el lanzamiento" no longer matches the filter: the next one has the focus.
		await waitFor(() =>
			expect(
				screen.getByRole("link", { name: "Escribir las notas" }),
			).toHaveFocus(),
		);
	});

	it("deletes from the panel: closes it, offers Undo and focuses the heading", async () => {
		const { user, db, path } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("button", { name: "Más acciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Eliminar" }));
		const confirm = (await screen.findAllByRole("dialog")).at(-1);
		await user.click(
			within(confirm as HTMLElement).getByRole("button", { name: "Eliminar" }),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(path()).toBe(base);
		expect(await screen.findByText("PUL-1 eliminada")).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
		);
		// Wait until the toast is on screen and finished entering before clicking Undo.
		const undo = await screen.findByRole("button", { name: "Deshacer" });
		await waitFor(() => {
			expect(undo).toBeVisible();
			expect(undo.closest("[data-state]")).toHaveAttribute(
				"data-state",
				"open",
			);
		});
		await user.click(undo);
		await waitFor(() =>
			expect(
				db.calls.some(
					(c) => c.method === "POST" && c.path === "/tasks/t1/restore",
				),
			).toBe(true),
		);
	});

	it("does not flash 'not found' while a task deleted from the panel closes it", async () => {
		const { user, path } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("button", { name: "Más acciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Eliminar" }));
		const confirm = (await screen.findAllByRole("dialog")).at(-1);
		let flashed = false;
		const watch = new MutationObserver(() => {
			if (document.body.textContent?.includes("No encontramos esa tarea"))
				flashed = true;
		});
		watch.observe(document.body, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		await user.click(
			within(confirm as HTMLElement).getByRole("button", { name: "Eliminar" }),
		);
		await waitFor(() => expect(path()).toBe(base));
		await screen.findByText("PUL-1 eliminada");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		watch.disconnect();
		expect(flashed).toBe(false);
	});

	it("a click outside the panel closes it, unless a text is waiting to be saved", async () => {
		const { user, path } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await panel();
		const box = await within(dialog).findByRole("textbox", {
			name: "Comentario",
		});
		await user.type(box, "Algo a medias");
		await new Promise((r) => setTimeout(r, 50));
		await user.click(outside());
		expect(
			await screen.findByText("Hay texto sin guardar en el panel"),
		).toBeInTheDocument();
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(box).toHaveValue("Algo a medias");
		expect(query(path()).get("peek")).toBe("PUL-1");
		await user.clear(box);
		await user.click(outside());
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("Escape while editing the title cancels the edit, not the panel", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("button", { name: "Editar título" }),
		);
		await within(dialog).findByRole("textbox", { name: "Título" });
		await user.keyboard("{Escape}");
		expect(
			within(dialog).queryByRole("textbox", { name: "Título" }),
		).toBeNull();
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("puts the description before the properties and has no accessibility violations", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await panel();
		const description = await within(dialog).findByRole("heading", {
			level: 2,
			name: "Descripción",
		});
		const properties = within(dialog).getByRole("complementary", {
			name: "Propiedades",
		});
		expect(
			description.compareDocumentPosition(properties) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		await expectNoA11yViolations();
	});
});

describe("task side panel details", () => {
	afterEach(() => document.body.removeAttribute("style"));

	it("an empty ?peek= opens no panel", async () => {
		const { path } = await renderApp("/w/acme/p/PUL/list?peek=", {
			db: { tasks: tasks() },
		});
		await screen.findByRole("link", { name: "Preparar el lanzamiento" });
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(path()).toContain("peek=");
	});

	it("a wrong reference inside a project view does not break the board's heading", async () => {
		await renderApp("/w/acme/p/PUL/board?peek=NOPE-1", {
			db: { tasks: tasks() },
		});
		await panel();
		expect(
			screen.getByRole("heading", { level: 1, hidden: true, name: "Pulso" }),
		).toBeInTheDocument();
	});

	it("replaces an old reference in peek with the current one", async () => {
		const { path } = await renderApp("/w/acme/p/PUL/list?peek=pul-1", {
			db: { tasks: tasks() },
		});
		await panel();
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/list?peek=PUL-1"));
	});
});
