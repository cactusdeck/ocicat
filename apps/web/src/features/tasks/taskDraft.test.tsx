import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import { makeMember, makeTask, makeUser } from "../../testing/fixtures";
import { keepMoreDetailsOpen } from "../../testing/moreDetails";
import { renderApp, toastAction } from "../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

/** The dimmed area around the sheet: a click there is a click outside it. */
const outside = () =>
	document.querySelector<HTMLElement>('[class*="overlay"]') as HTMLElement;
/** The description's visual editor (a contenteditable), once its chunk has loaded. */
const richBox = (dialog: HTMLElement) =>
	waitFor(() => {
		const box = dialog.querySelector(".ProseMirror");
		if (!box) throw new Error("the visual editor is not there yet");
		return box as HTMLElement & { editor: Editor };
	});
const created = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "POST" && c.path === "/tasks");

async function openSheet(
	db: Record<string, unknown> = {},
	route = "/w/acme/p/PUL/list",
) {
	const result = await renderApp(route, { db });
	await result.user.click(
		await screen.findByRole("button", { name: "Nueva tarea" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
	const title = within(dialog).getByRole("textbox", { name: "Título" });
	return { ...result, dialog, title };
}

// The description editor's chunk loads on demand; once, before the tests.
beforeAll(() => import("./editor/RichEditor"), 30_000);

describe("creating a task in the sheet", () => {
	it("opens empty in the person's surface, title focused", async () => {
		const { dialog, title } = await openSheet({
			users: [makeUser({ taskView: "modal" }), beto],
		});
		expect(dialog).toHaveAttribute("data-surface", "modal");
		expect(title).toHaveFocus();
		expect(title).toHaveValue("");
		// The same parts as a task: the document, the column and the foot.
		expect(
			within(dialog).getByRole("complementary", { name: "Propiedades" }),
		).toBeInTheDocument();
		expect((await richBox(dialog)).textContent).toBe("");
		expect(title).toHaveFocus();
		expect(
			within(dialog).getByRole("combobox", { name: "Estado" }),
		).toHaveTextContent("Por hacer");
		expect(
			within(dialog).getByRole("button", { name: "Fechas" }),
		).toHaveTextContent("Sin fechas");
		expect(within(dialog).getByTestId("attachment-drop")).toBeInTheDocument();
		const create = within(dialog).getByRole("button", { name: "Crear tarea" });
		expect(create).toHaveAttribute("aria-keyshortcuts", "Control+Enter");
		expect(
			within(dialog).getByRole("checkbox", { name: "Crear otra" }),
		).not.toBeChecked();
	});

	it("creates with dates, estimate, epic, parent and the main assignee", async () => {
		keepMoreDetailsOpen();
		const { user, db, dialog, title } = await openSheet({
			users: [ana, beto],
			members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
			tasks: [
				makeTask({ number: 1, type: "epic", title: "Launch v2" }),
				makeTask({ number: 2, title: "Parent one" }),
			],
		});
		await user.type(title, "With everything");
		// The main assignee is one of the assignees.
		await user.click(within(dialog).getByRole("button", { name: /Asignados/ }));
		const people = await screen.findByRole("dialog", { name: "Asignados" });
		await user.click(
			within(people).getByRole("checkbox", { name: "Ana Perez" }),
		);
		await user.click(
			within(people).getByRole("checkbox", { name: "Beto Ruiz" }),
		);
		await user.keyboard("{Escape}");
		await user.click(
			within(dialog).getByRole("button", {
				name: "Responsable principal: Beto Ruiz",
			}),
		);
		// Dates.
		await user.click(within(dialog).getByRole("button", { name: "Fechas" }));
		fireEvent.change(await screen.findByLabelText("Inicio"), {
			target: { value: "2026-12-01" },
		});
		fireEvent.change(screen.getByLabelText("Fecha límite"), {
			target: { value: "2026-12-10" },
		});
		await user.keyboard("{Escape}");
		expect(
			within(dialog).getByRole("button", { name: "Fechas" }),
		).toHaveTextContent("1 dic → 10 dic");
		// Estimate.
		await user.type(
			within(dialog).getByRole("spinbutton", { name: "Estimación" }),
			"5",
		);
		await user.tab();
		// Epic.
		await user.click(within(dialog).getByRole("button", { name: /^Épica/ }));
		const epics = await screen.findByRole("dialog", { name: "Épica" });
		await user.click(
			await within(epics).findByRole("button", { name: /Launch v2/ }),
		);
		expect(
			within(dialog).getByRole("button", { name: /^Épica/ }),
		).toHaveTextContent("Launch v2");
		// Parent.
		await user.click(
			within(dialog).getByRole("button", { name: /^Tarea padre/ }),
		);
		await user.type(
			screen.getByRole("textbox", { name: "Buscar tarea" }),
			"PUL-2{Enter}",
		);
		await waitFor(() =>
			expect(
				within(dialog).getByRole("button", { name: /^Tarea padre/ }),
			).toHaveTextContent("Parent one"),
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() => expect(created(db)).toHaveLength(1));
		expect(created(db)[0]?.body).toEqual({
			projectId: "p1",
			title: "With everything",
			description: "",
			statusId: "p1-s1",
			priority: "none",
			type: "task",
			assigneeIds: ["u1", "u2"],
			labelIds: [],
			primaryAssigneeId: "u2",
			estimate: 5,
			startDate: "2026-12-01",
			dueDate: "2026-12-10",
			epicId: "t1",
			parentId: "t2",
		});
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
	});

	it("Ctrl+Enter creates from the description editor", async () => {
		const { user, db, dialog, title } = await openSheet();
		await user.type(title, "From the editor");
		const box = await richBox(dialog);
		box.editor.commands.focus();
		box.editor.commands.insertContent("Some words");
		fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
		await waitFor(() => expect(created(db)).toHaveLength(1));
		expect(created(db)[0]?.body).toMatchObject({
			title: "From the editor",
			description: "Some words",
		});
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		// ⌘+Enter on a Mac, from the title too.
		await user.click(screen.getByRole("button", { name: "Nueva tarea" }));
		const again = await screen.findByRole("dialog", { name: "Nueva tarea" });
		const second = within(again).getByRole("textbox", { name: "Título" });
		await user.type(second, "Second");
		await user.keyboard("{Meta>}{Enter}{/Meta}");
		await waitFor(() => expect(created(db)).toHaveLength(2));
	});

	it("«Crear otra» keeps the sheet open with the values and an empty title", async () => {
		const { user, db, dialog, title } = await openSheet();
		await user.type(title, "First");
		await user.click(
			within(dialog).getByRole("combobox", { name: "Prioridad" }),
		);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		await user.click(within(dialog).getByRole("button", { name: "Fechas" }));
		fireEvent.change(await screen.findByLabelText("Fecha límite"), {
			target: { value: "2026-12-24" },
		});
		await user.keyboard("{Escape}");
		await user.click(
			within(dialog).getByRole("checkbox", { name: "Crear otra" }),
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() => expect(created(db)).toHaveLength(1));
		await waitFor(() => expect(title).toHaveValue(""));
		expect(title).toHaveFocus();
		expect(
			screen.getByRole("dialog", { name: "Nueva tarea" }),
		).toBeInTheDocument();
		expect(
			within(dialog).getByRole("combobox", { name: "Prioridad" }),
		).toHaveTextContent("Alta");
		await user.type(title, "Second");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() => expect(created(db)).toHaveLength(2));
		expect(created(db)[1]?.body).toMatchObject({
			title: "Second",
			priority: "high",
			dueDate: "2026-12-24",
		});
	});

	it("a click outside with a typed title is blocked", async () => {
		const { user, title } = await openSheet();
		await user.type(title, "Half a thought");
		await user.click(outside());
		expect(
			await screen.findByText(
				"La tarea nueva tiene cambios: créala, o ciérrala con la ✕ para descartarlos",
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole("dialog", { name: "Nueva tarea" }),
		).toBeInTheDocument();
		expect(title).toHaveValue("Half a thought");
		// Escape away from the title is held back too; the ✕ discards it.
		await user.click(screen.getByRole("combobox", { name: "Prioridad" }));
		await user.keyboard("{Escape}");
		await user.keyboard("{Escape}");
		expect(
			screen.getByRole("dialog", { name: "Nueva tarea" }),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Cerrar" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
	});

	it("an empty sheet closes with a click outside or Escape", async () => {
		const { user } = await openSheet();
		await user.click(outside());
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(screen.getByRole("button", { name: "Nueva tarea" })).toHaveFocus();
		await user.click(screen.getByRole("button", { name: "Nueva tarea" }));
		await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
	});

	it("«Abrir» in the toast opens the new task in the sheet", async () => {
		const { user, path, title, dialog } = await openSheet();
		await user.type(title, "Open me");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await user.click(await toastAction("Abrir"));
		expect(path()).toBe("/w/acme/p/PUL/list?peek=PUL-1");
		expect(
			await screen.findByRole("heading", { level: 2, name: "Open me" }),
		).toBeInTheDocument();
	});

	it("from the palette outside a list, «Abrir» opens the project's board with the sheet", async () => {
		const { user, path } = await renderApp("/w/acme");
		await screen.findByRole("heading", { level: 1 });
		await user.keyboard("c");
		const choose = await screen.findByRole("dialog", {
			name: "¿En qué proyecto?",
		});
		await user.click(within(choose).getByRole("button", { name: /Ocicat/ }));
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"From anywhere",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await user.click(await toastAction("Abrir"));
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/board?peek=PUL-1"));
		expect(
			await screen.findByRole("heading", { level: 2, name: "From anywhere" }),
		).toBeInTheDocument();
	});

	it("files dropped and an image pasted are uploaded once the task exists", async () => {
		const { user, db, dialog, title } = await openSheet();
		await user.type(title, "With files");
		const input = within(dialog).getByTestId("attachment-input");
		await user.upload(input, [
			new File(["a"], "plan.pdf", { type: "application/pdf" }),
			new File(["b"], "notes.txt", { type: "text/plain" }),
		]);
		expect(within(dialog).getByText("plan.pdf")).toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("button", { name: "Quitar notes.txt" }),
		);
		expect(within(dialog).queryByText("notes.txt")).toBeNull();
		// An image pasted in the description shows from this browser until it is uploaded.
		await user.click(within(dialog).getByRole("button", { name: "Markdown" }));
		const area = within(dialog).getByRole("textbox", { name: "Descripción" });
		fireEvent.paste(area, {
			clipboardData: {
				files: [new File(["png"], "shot.png", { type: "image/png" })],
				types: ["Files"],
			},
		});
		await waitFor(() =>
			expect((area as HTMLTextAreaElement).value).toMatch(
				/^!\[shot\.png\]\(blob:/,
			),
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() => expect(created(db)).toHaveLength(1));
		// The files go up in the order they came: the dropped file first, then the image.
		expect(created(db)[0]?.body).toMatchObject({
			description: "![shot.png](pending:1)",
		});
		await waitFor(() =>
			expect(db.attachments.map((a) => a.name)).toEqual([
				"plan.pdf",
				"shot.png",
			]),
		);
		await waitFor(() =>
			expect(db.descriptions[db.tasks[0]?.id ?? ""]).toBe(
				`![shot.png](${db.attachments[1]?.url})`,
			),
		);
		expect(JSON.stringify(db.calls)).not.toContain("blob:");
	});

	it("a guest gets no way to create a task", async () => {
		await renderApp("/w/acme/p/PUL/list", {
			db: {
				session: "u2",
				guestGrants: ["p1"],
				members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
				tasks: [makeTask({ number: 1 })],
			},
		});
		await screen.findByText("Task 1");
		expect(
			screen.queryByRole("button", { name: "Nueva tarea" }),
		).not.toBeInTheDocument();
	});

	it("a member sees the milestone (a guest cannot create at all)", async () => {
		keepMoreDetailsOpen();
		const { dialog } = await openSheet();
		expect(
			within(dialog).getByRole("combobox", { name: "Hito" }),
		).toBeInTheDocument();
	});
});
