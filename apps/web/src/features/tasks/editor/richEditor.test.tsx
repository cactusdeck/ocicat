import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import { makeTask } from "../../../testing/fixtures";
import { renderApp } from "../../../testing/render";

const patches = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "PATCH" && c.path === "/tasks/t1");

const open = (description: string) =>
	renderApp("/w/acme/t/PUL-1", {
		db: {
			tasks: [makeTask({ number: 1, title: "Prepare the launch" })],
			descriptions: { t1: description },
		},
	});

/** The visual editor's text box (a contenteditable), once its chunk has loaded. */
const richBox = () =>
	waitFor(() => {
		const box = document.querySelector(".ProseMirror");
		if (!box) throw new Error("the visual editor is not there yet");
		return box as HTMLElement & { editor: Editor };
	});

// The editor's chunk loads on demand; once, before the tests, where its time is not measured.
beforeAll(() => import("./RichEditor"), 30_000);

describe("the visual description editor", () => {
	it("editing opens the visual editor with a toolbar, loaded on demand", async () => {
		const { user } = await open("## Goal\n\nShip **it**");
		await screen.findByRole("heading", { name: "Goal" });
		expect(document.querySelector(".ProseMirror")).toBeNull();
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const box = await richBox();
		expect(box).toHaveAttribute("contenteditable", "true");
		expect(box).toHaveAccessibleName("Descripción");
		const toolbar = screen.getByRole("toolbar", { name: "Formato" });
		for (const name of [
			"Negrita",
			"Cursiva",
			"Código",
			"Enlace",
			"Título",
			"Lista",
			"Lista numerada",
			"Lista de tareas",
			"Cita",
			"Bloque de código",
			"Imagen o archivo",
		])
			expect(
				toolbar.querySelector(`[aria-label="${name}"]`),
				name,
			).not.toBeNull();
		expect(box.querySelector("h2")?.textContent).toBe("Goal");
		expect(box.querySelector("strong")?.textContent).toBe("it");
		expect(screen.getByRole("button", { name: "Markdown" })).toHaveAttribute(
			"aria-pressed",
			"false",
		);
	});

	it("«Markdown» shows the same text, and back", async () => {
		const { user } = await open("Text **initial**");
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		await richBox();
		await user.click(screen.getByRole("button", { name: "Markdown" }));
		const area = screen.getByRole("textbox", { name: "Descripción" });
		expect(area.tagName).toBe("TEXTAREA");
		expect(area).toHaveValue("Text **initial**");
		await user.type(area, " more");
		await user.click(screen.getByRole("button", { name: "Markdown" }));
		const box = await richBox();
		expect(box.textContent).toBe("Text initial more");
		expect(box.querySelector("strong")?.textContent).toBe("initial");
	});

	it("bold from the toolbar saves Markdown", async () => {
		const { db, user } = await open("hello");
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const box = await richBox();
		box.editor.commands.selectAll();
		await user.click(screen.getByRole("button", { name: "Negrita" }));
		expect(screen.getByRole("button", { name: "Negrita" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({ description: "**hello**" }),
		);
		expect((await screen.findByText("hello")).tagName).toBe("STRONG");
	});

	it("a description the editor would rewrite opens as Markdown with a note, and saving without changes sends nothing", async () => {
		const source =
			"<details>x</details>\n\n* a\n\n[r][1]\n\n[1]: https://e.com";
		const { db, user } = await open(source);
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		expect(
			await screen.findByText(
				"Esta descripción tiene Markdown que el editor visual cambiaría; se abre como texto para no tocarla.",
			),
		).toBeInTheDocument();
		const area = screen.getByRole("textbox", { name: "Descripción" });
		expect(area.tagName).toBe("TEXTAREA");
		expect(area).toHaveValue(source);
		expect(screen.getByRole("button", { name: "Markdown" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		// Looking at it in the visual editor and coming back changes nothing either.
		await user.click(screen.getByRole("button", { name: "Markdown" }));
		await richBox();
		await user.click(screen.getByRole("button", { name: "Markdown" }));
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "Guardar" }),
			).not.toBeInTheDocument(),
		);
		expect(patches(db)).toEqual([]);
	});

	it("opening and saving a description it keeps sends nothing", async () => {
		const { db, user } = await open("## Goal\nOne PDF a month.");
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const box = await richBox();
		// A selection change and a trailing paragraph are not edits.
		box.editor.commands.selectAll();
		box.editor.commands.focus("end");
		fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "Guardar" }),
			).not.toBeInTheDocument(),
		);
		expect(patches(db)).toEqual([]);
	});

	it("a pasted image uploads and becomes an image in the editor", async () => {
		const { db, user } = await open("Text");
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const box = await richBox();
		box.editor.commands.focus("end");
		const file = new File(["png"], "screenshot.png", { type: "image/png" });
		fireEvent.paste(box, {
			clipboardData: { files: [file], types: ["Files"], getData: () => "" },
		});
		await waitFor(() =>
			expect(box.querySelector("img")).toHaveAttribute(
				"src",
				"/api/v1/attachments/a100/content",
			),
		);
		expect(
			db.calls.find((c) => c.path === "/tasks/t1/attachments")?.body,
		).toMatchObject({ name: "screenshot.png", contentType: "image/png" });
		fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({
				description: "Text![screenshot.png](/api/v1/attachments/a100/content)",
			}),
		);
	});

	it("a typed web address becomes a link and is saved as typed; a bare domain stays text", async () => {
		const { db, user } = await open("Notes");
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const box = await richBox();
		box.editor.commands.focus("end");
		// Typed one character at a time, the way the keyboard reaches the editor.
		for (const char of " see https://example.com/a_b and example.com ok") {
			const { view } = box.editor;
			view.dispatch(view.state.tr.insertText(char));
		}
		await waitFor(() =>
			expect(box.querySelector("a")).toHaveAttribute(
				"href",
				"https://example.com/a_b",
			),
		);
		expect(box.querySelectorAll("a")).toHaveLength(1);
		fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({
				description: "Notes see https://example.com/a_b and example.com ok",
			}),
		);
	});

	it("Escape cancels the edit and keeps the description as it was", async () => {
		const { db, user } = await open("hello");
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const box = await richBox();
		box.editor.commands.insertContent(" world");
		fireEvent.keyDown(box, { key: "Escape" });
		await waitFor(() =>
			expect(document.querySelector(".ProseMirror")).toBeNull(),
		);
		expect(await screen.findByText("hello")).toBeInTheDocument();
		expect(patches(db)).toEqual([]);
	});
});
