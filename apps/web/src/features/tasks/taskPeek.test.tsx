import type { TaskSummaryDTO } from "@ocicat/shared";
import { screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { http } from "msw";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { makeTask, makeUser } from "../../testing/fixtures";
import {
	expectNoA11yViolations,
	renderApp,
	toastAction,
} from "../../testing/render";
import { server } from "../../testing/server";
import { reportDraft } from "./drafts";

const TODO = "p1-s1";
const DOING = "p1-s2";
const tasks = (): TaskSummaryDTO[] => [
	makeTask({ number: 1, title: "Prepare the launch" }),
	makeTask({ number: 2, title: "Write the notes" }),
	makeTask({ number: 3, title: "Review prices", statusId: DOING }),
];
const query = (path: string) => new URLSearchParams(path.split("?")[1] ?? "");

/** The rows and cards sit behind the panel while it is open: they are hidden from the tree. */
const rowLink = (title: string) =>
	screen.findByRole("link", { name: title, hidden: true });
const panel = () => screen.findByRole("dialog");
/** The dimmed area around the panel: a click there is a click outside it. */
const outside = () =>
	document.querySelector<HTMLElement>('[class*="overlay"]') as HTMLElement;

/** The description's visual editor (a contenteditable), once its chunk has loaded. */
const richBox = () =>
	waitFor(() => {
		const box = document.querySelector(".ProseMirror");
		if (!box) throw new Error("the visual editor is not there yet");
		return box as HTMLElement & { editor: Editor };
	});

// The description editor's chunk loads on demand; once, before the tests.
beforeAll(() => import("./editor/RichEditor"), 30_000);

describe.each([
	["list", "/w/acme/p/PUL/list"],
	["board", "/w/acme/p/PUL/board"],
])("task side panel over the %s", (_name, base) => {
	const open = (search = "") =>
		renderApp(`${base}${search}`, { db: { tasks: tasks() } });

	it("opens with a click on the task, keeps the link to the page and shows the title in an h2", async () => {
		const { user, path } = await open();
		const link = await screen.findByRole("link", {
			name: "Prepare the launch",
		});
		expect(link).toHaveAttribute("href", "/w/acme/t/PUL-1");
		await user.click(link);
		const dialog = await panel();
		expect(path()).toBe(`${base}?peek=PUL-1`);
		expect(
			await within(dialog).findByRole("heading", {
				level: 2,
				name: "Prepare the launch",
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
			name: "Prepare the launch",
		});
		link.focus();
		await user.keyboard("{Enter}");
		await panel();
		expect(path()).toBe(`${base}?peek=PUL-1`);
	});

	it("leaves Ctrl, Meta and middle clicks to the browser (the full page)", async () => {
		const { path } = await open();
		const link = await screen.findByRole("link", {
			name: "Prepare the launch",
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
			name: "Prepare the launch",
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
				screen.getByRole("link", { name: "Prepare the launch" }),
			).toHaveFocus(),
		);
	});

	it("closes with Back, and with the Close button", async () => {
		const { user, path, back } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Write the notes" }),
		);
		await panel();
		await back();
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(path()).toBe(base);
		await user.click(
			await screen.findByRole("link", { name: "Write the notes" }),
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
				name: "Write the notes",
			}),
		).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(path()).toBe(base);
		expect(
			await screen.findByRole("link", { name: "Write the notes" }),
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
				name: "Prepare the launch",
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
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("button", { name: "Editar título" }),
		);
		const input = await within(dialog).findByRole("textbox", {
			name: "Título",
		});
		await user.clear(input);
		await user.type(input, "Prepare the release{Enter}");
		expect(await rowLink("Prepare the release")).toBeInTheDocument();
	});

	it("moves the task to another status when it is changed in the panel", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Estado" }),
		);
		await user.click(await screen.findByRole("option", { name: "En curso" }));
		await waitFor(() =>
			expect(db.tasks.find((x) => x.id === "t1")?.statusId).toBe(DOING),
		);
		const home = (await rowLink("Prepare the launch")).closest("section");
		await waitFor(() =>
			expect(
				(
					screen
						.getByRole("link", {
							name: "Prepare the launch",
							hidden: true,
						})
						.closest("section") as HTMLElement
				).textContent,
			).toContain("Review prices"),
		);
		expect(home).not.toBeNull();
		// The task left "Por hacer" and sits with the other one in progress.
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() =>
			expect(
				screen.getByRole("link", { name: "Prepare the launch" }),
			).toHaveFocus(),
		);
	});

	it("keeps the focus in the panel while the task moves behind it", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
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
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Estado" }),
		);
		await user.click(await screen.findByRole("option", { name: "En curso" }));
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		// "Prepare the launch" no longer matches the filter: the next one has the focus.
		await waitFor(() =>
			expect(
				screen.getByRole("link", { name: "Write the notes" }),
			).toHaveFocus(),
		);
	});

	it("deletes from the panel: closes it, offers Undo and focuses the heading", async () => {
		const { user, db, path } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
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
		await user.click(await toastAction("Deshacer"));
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
			await screen.findByRole("link", { name: "Prepare the launch" }),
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
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		const box = await within(dialog).findByRole("textbox", {
			name: "Comentario",
		});
		await user.type(box, "Something half done");
		await new Promise((r) => setTimeout(r, 50));
		await user.click(outside());
		expect(
			await screen.findByText("Hay texto sin guardar en el panel"),
		).toBeInTheDocument();
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(box).toHaveValue("Something half done");
		expect(query(path()).get("peek")).toBe("PUL-1");
		await user.clear(box);
		await user.click(outside());
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("Escape while editing the title cancels the edit, not the panel", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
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

	it("puts the properties right after the title, then the description, and has no accessibility violations", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		const title = await within(dialog).findByRole("heading", {
			level: 2,
			name: "Prepare the launch",
		});
		const description = await within(dialog).findByRole("heading", {
			level: 2,
			name: "Descripción",
		});
		const properties = within(dialog).getByRole("complementary", {
			name: "Propiedades",
		});
		expect(
			title.compareDocumentPosition(properties) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			properties.compareDocumentPosition(description) &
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
		await screen.findByRole("link", { name: "Prepare the launch" });
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(path()).toContain("peek=");
	});

	it("a wrong reference inside a project view does not break the board's heading", async () => {
		await renderApp("/w/acme/p/PUL/board?peek=NOPE-1", {
			db: { tasks: tasks() },
		});
		await panel();
		expect(
			screen.getByRole("heading", { level: 1, hidden: true, name: "Ocicat" }),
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

describe("task sheet surface", () => {
	it("opens as a centered window when the preference is modal", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: tasks(),
				users: [makeUser({ taskView: "modal" }), makeUser({ id: "u2" })],
			},
		});
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		await waitFor(() =>
			expect(dialog).toHaveAttribute("data-surface", "modal"),
		);
		expect(
			within(dialog).getByRole("button", { name: "Ventana centrada" }),
		).toHaveAttribute("aria-pressed", "true");
	});

	it("the switch turns the side panel into a window at once, keeps what is being typed and saves the choice", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		expect(dialog).toHaveAttribute("data-surface", "drawer");
		await user.click(
			await within(dialog).findByRole("button", { name: "Editar título" }),
		);
		const input = await within(dialog).findByRole("textbox", {
			name: "Título",
		});
		await user.clear(input);
		await user.type(input, "Half a new title");
		const choice = within(dialog).getByRole("group", { name: "Cómo se abre" });
		await user.click(
			within(choice).getByRole("button", { name: "Ventana centrada" }),
		);
		expect(screen.getByRole("dialog")).toBe(dialog);
		expect(dialog).toHaveAttribute("data-surface", "modal");
		expect(document.documentElement.dataset.taskView).toBe("modal");
		expect(within(dialog).getByRole("textbox", { name: "Título" })).toHaveValue(
			"Half a new title",
		);
		await waitFor(() =>
			expect(db.calls).toContainEqual(
				expect.objectContaining({
					method: "PATCH",
					path: "/auth/me",
					body: { taskView: "modal" },
				}),
			),
		);
		expect(db.users.find((u) => u.id === "u1")?.taskView).toBe("modal");
	});

	it("the switch goes back to the side panel when the choice cannot be saved", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: tasks(),
				failures: {
					"PATCH /auth/me": {
						status: 500,
						code: "internal",
						message: "Error",
					},
				},
			},
		});
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("button", { name: "Ventana centrada" }),
		);
		expect(
			await screen.findByText("Algo salió mal. Inténtalo de nuevo."),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(dialog).toHaveAttribute("data-surface", "drawer"),
		);
	});

	it("a click outside is blocked while a description draft is unsaved, even without a textarea", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		await within(dialog).findByRole("heading", {
			level: 2,
			name: "Prepare the launch",
		});
		// No textarea holds the draft (a rich editor is not one): only the drafts store knows.
		for (const box of dialog.querySelectorAll("textarea"))
			expect(box).toHaveValue("");
		reportDraft("t1", "description", "x");
		await user.click(outside());
		expect(
			await screen.findByText("Hay texto sin guardar en el panel"),
		).toBeInTheDocument();
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		reportDraft("t1", "description", null);
		await user.click(outside());
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("a click outside is blocked while the visual editor holds unsaved text", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("button", { name: /^Editar$/ }),
		);
		const box = await richBox();
		box.editor.commands.insertContent("Half a thought");
		await user.click(outside());
		expect(
			await screen.findByText("Hay texto sin guardar en el panel"),
		).toBeInTheDocument();
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(box.textContent).toContain("Half a thought");
		expect(query(path()).get("peek")).toBe("PUL-1");
	});

	it("Escape in the visual editor cancels the edit, not the sheet", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const dialog = await panel();
		await user.click(
			await within(dialog).findByRole("button", { name: /^Editar$/ }),
		);
		const box = await richBox();
		box.editor.commands.insertContent("Not kept");
		box.focus();
		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(document.querySelector(".ProseMirror")).toBeNull(),
		);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(within(dialog).queryByText("Not kept")).toBeNull();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});
});

describe("task side panel loading", () => {
	it("a slow task shows the loading mark in the panel, with the reference as its title", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		const link = await screen.findByRole("link", {
			name: "Prepare the launch",
		});
		server.use(
			http.get(
				"*/api/v1/workspaces/:ws/tasks/PUL-1",
				() => new Promise(() => {}),
			),
		);
		await user.click(link);
		const dialog = await screen.findByRole("dialog", { name: "PUL-1" });
		const started = performance.now();
		expect(
			within(dialog).queryByRole("status", { name: "Cargando" }),
		).toBeNull();
		const mark = await within(dialog).findByRole(
			"status",
			{ name: "Cargando" },
			{ timeout: 2000 },
		);
		expect(performance.now() - started).toBeGreaterThanOrEqual(250);
		expect(mark.querySelectorAll("polygon")).toHaveLength(5);
	});
});
