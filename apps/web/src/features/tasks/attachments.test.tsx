import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeTask } from "../../testing/fixtures";
import { renderApp } from "../../testing/render";

const attachment = (n: number, over: object = {}) => ({
	id: `a${n}`,
	taskId: "t1",
	name: `archivo${n}.pdf`,
	contentType: "application/pdf",
	size: 2048 * n,
	uploadedBy: "u1",
	createdAt: 1_700_000_000_000,
	url: `/api/v1/attachments/a${n}/content`,
	...over,
});
const open = (db: Record<string, unknown> = {}) =>
	renderApp("/w/acme/t/PUL-1", {
		db: { tasks: [makeTask({ number: 1, title: "Con adjuntos" })], ...db },
	});
const input = async () =>
	(await screen.findByTestId("attachment-input")) as HTMLInputElement;
const uploads = (db: { calls: { path: string }[] }) =>
	db.calls.filter((c) => c.path === "/tasks/t1/attachments");

describe("task attachments", () => {
	it("lists name, size, who and when", async () => {
		await open({ attachments: [attachment(1)] });
		expect(
			await screen.findByRole("link", { name: "archivo1.pdf" }),
		).toHaveAttribute("href", "/api/v1/attachments/a1/content");
		expect(
			await screen.findByText(/2 KB, subido por Ana Pérez, /),
		).toBeInTheDocument();
	});

	it("uploads a file with its name and type", async () => {
		const { db, user } = await open();
		await user.upload(
			await input(),
			new File(["hola"], "notas.txt", { type: "text/plain" }),
		);
		expect(
			await screen.findByRole("link", { name: "notas.txt" }),
		).toBeInTheDocument();
		expect(uploads(db)[0]).toMatchObject({
			body: { name: "notas.txt", contentType: "text/plain", size: 4 },
		});
	});

	it("warns about a file over 25 MB without sending it", async () => {
		const { db, user } = await open();
		const big = new File(["x"], "enorme.zip", { type: "application/zip" });
		Object.defineProperty(big, "size", { value: 26 * 1024 * 1024 });
		await user.upload(await input(), big);
		expect(
			await screen.findByText("enorme.zip pesa más de 25 MB y no se subió"),
		).toBeInTheDocument();
		expect(uploads(db)).toEqual([]);
	});

	it.each([
		[
			"too many uploads at once",
			{
				failures: {
					"POST /tasks/t1/attachments": {
						status: 429,
						code: "rate_limited",
						message:
							"Hay demasiadas subidas en curso. Inténtalo de nuevo en unos segundos.",
					},
				},
			},
			"Hay demasiadas subidas en curso. Inténtalo de nuevo en unos segundos.",
		],
		[
			"the hourly quota",
			{ uploadHits: 60 },
			"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
		],
		[
			"the per-task limit",
			{
				attachments: Array.from({ length: 50 }, (_, i) =>
					attachment(i + 1, { size: 10 }),
				),
			},
			"Una tarea admite como máximo 50 adjuntos",
		],
	])("shows the server's refusal for %s", async (_name, db, message) => {
		const { user } = await open(db);
		await user.upload(
			await input(),
			new File(["hola"], "otro.txt", { type: "text/plain" }),
		);
		expect(await screen.findByText(message)).toBeInTheDocument();
		expect(
			screen.queryByRole("link", { name: "otro.txt" }),
		).not.toBeInTheDocument();
	});

	it("shows the server's refusal of an empty file", async () => {
		const { user } = await open();
		await user.upload(
			await input(),
			new File([], "vacio.txt", { type: "text/plain" }),
		);
		expect(
			await screen.findByText("El archivo está vacío"),
		).toBeInTheDocument();
	});

	it("asks before deleting, and cancelling returns the focus to the button", async () => {
		const { db, user } = await open({ attachments: [attachment(1)] });
		const remove = await screen.findByRole("button", {
			name: "Eliminar archivo1.pdf",
		});
		await user.click(remove);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Eliminar archivo1.pdf?",
		});
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(remove).toHaveFocus());
		expect(db.calls.some((c) => c.method === "DELETE")).toBe(false);
	});

	it("deletes after confirming and moves the focus to the next file", async () => {
		const { db, user } = await open({
			attachments: [attachment(1), attachment(2)],
		});
		await user.click(
			await screen.findByRole("button", { name: "Eliminar archivo1.pdf" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		await waitFor(() =>
			expect(
				screen.queryByRole("link", { name: "archivo1.pdf" }),
			).not.toBeInTheDocument(),
		);
		expect(db.calls.find((c) => c.method === "DELETE")?.path).toBe(
			"/attachments/a1",
		);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Eliminar archivo2.pdf" }),
			).toHaveFocus(),
		);
	});

	it("moves the focus to the upload button after deleting the last file", async () => {
		const { user } = await open({ attachments: [attachment(1)] });
		await user.click(
			await screen.findByRole("button", { name: "Eliminar archivo1.pdf" }),
		);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Eliminar",
			}),
		);
		await waitFor(() =>
			expect(screen.getByText("Sin adjuntos")).toBeInTheDocument(),
		);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Subir archivo" }),
			).toHaveFocus(),
		);
	});

	it("shows the server's refusal inside the dialog and keeps the file", async () => {
		const { user } = await open({
			attachments: [attachment(1)],
			failures: {
				"DELETE /attachments/a1": {
					status: 404,
					code: "not_found",
					message: "No encontramos ese adjunto",
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Eliminar archivo1.pdf" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		expect(
			await within(dialog).findByText("No encontramos ese adjunto"),
		).toBeInTheDocument();
		// The page behind the modal dialog is hidden from the accessibility tree, not removed.
		expect(
			screen.getByRole("link", { name: "archivo1.pdf", hidden: true }),
		).toBeInTheDocument();
	});
});
