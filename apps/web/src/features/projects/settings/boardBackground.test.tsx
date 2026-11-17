import { BOARD_BACKGROUND_MAX_BYTES } from "@cactusdeck/pulso-shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { expectNoA11yViolations, renderApp } from "../../../testing/render";

const URL = "/w/acme/p/PUL/settings";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const file = (name: string, type: string, bytes: number[], size = 64) => {
	const data = new Uint8Array(size);
	data.set(bytes);
	return new File([data], name, { type });
};
type Call = { method: string; path: string; body: unknown };
const writes = (db: { calls: Call[] }) =>
	db.calls.filter((c) => c.method !== "GET");

async function section() {
	const heading = await screen.findByRole("heading", {
		name: "Fondo del tablero",
	});
	return within(heading.closest("section") as HTMLElement);
}
const preview = () =>
	document.querySelector<HTMLElement>("[data-board-preview]");

describe("project settings: board background", () => {
	it("starts with none and passes axe", async () => {
		await renderApp(URL);
		const box = await section();
		expect(box.getByText("Sin fondo")).toBeInTheDocument();
		expect(
			box.queryByRole("button", { name: "Quitar fondo" }),
		).not.toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("uses a palette color", async () => {
		const { user, db } = await renderApp(URL);
		const box = await section();
		await user.click(box.getByRole("radio", { name: "Azul" }));
		await user.click(box.getByRole("button", { name: "Usar este color" }));
		await waitFor(() =>
			expect(writes(db).at(-1)).toEqual({
				method: "PATCH",
				path: "/projects/p1",
				body: { background: { kind: "color", color: "blue" } },
			}),
		);
		expect(await screen.findByText("Fondo guardado")).toBeInTheDocument();
		await waitFor(() =>
			expect(preview()?.style.getPropertyValue("--board-bg")).toBe(
				"var(--color-blue)",
			),
		);
	});

	it("keeps the focus on “Usar este color” after saving, and says it was saved", async () => {
		const { user, db } = await renderApp(URL);
		const box = await section();
		await user.click(box.getByRole("radio", { name: "Azul" }));
		const use = box.getByRole("button", { name: "Usar este color" });
		await user.click(use);
		await waitFor(() =>
			expect(preview()?.style.getPropertyValue("--board-bg")).toBe(
				"var(--color-blue)",
			),
		);
		await waitFor(() => {
			const live = screen.getAllByRole("status");
			expect(live.some((s) => s.textContent?.includes("Fondo guardado"))).toBe(
				true,
			);
		});
		// The color is already the board's: the button says so, and keeps the focus it had.
		expect(use).toHaveFocus();
		expect(use).toHaveAttribute("aria-disabled", "true");
		const sent = writes(db).length;
		await user.click(use);
		expect(writes(db)).toHaveLength(sent);
	});

	it("uploads an image and shows it", async () => {
		const { db } = await renderApp(URL);
		const box = await section();
		fireEvent.change(box.getByLabelText(/Imagen de fondo/), {
			target: { files: [file("playa.png", "image/png", PNG)] },
		});
		await waitFor(() =>
			expect(writes(db).at(-1)).toMatchObject({
				method: "POST",
				path: "/projects/p1/background",
			}),
		);
		await waitFor(() =>
			expect(preview()?.style.getPropertyValue("--board-bg")).toMatch(
				/^url\("\/api\/v1\/projects\/p1\/background\?v=\w+"\)/,
			),
		);
		expect(await screen.findByText("Fondo guardado")).toBeInTheDocument();
	});

	it("refuses 2 MB + 1 byte and a page named .png before any request", async () => {
		const { db } = await renderApp(URL);
		const box = await section();
		const input = box.getByLabelText(/Imagen de fondo/);
		fireEvent.change(input, {
			target: {
				files: [
					file("grande.png", "image/png", PNG, BOARD_BACKGROUND_MAX_BYTES + 1),
				],
			},
		});
		expect(
			await box.findByText("La imagen pesa más de 2 MB"),
		).toBeInTheDocument();
		const html = Array.from("<html>", (c) => c.charCodeAt(0));
		fireEvent.change(input, {
			target: { files: [file("falso.png", "image/png", html)] },
		});
		expect(
			await box.findByText("Usa una imagen PNG, JPEG o WebP"),
		).toBeInTheDocument();
		expect(writes(db)).toEqual([]);
	});

	it("shows the server's refusal of the upload as sent", async () => {
		await renderApp(URL, {
			db: {
				failures: {
					"POST /projects/p1/background": {
						status: 507,
						code: "storage_full",
						message: "Insufficient Storage",
					},
				},
			},
		});
		const box = await section();
		fireEvent.change(box.getByLabelText(/Imagen de fondo/), {
			target: { files: [file("playa.png", "image/png", PNG)] },
		});
		expect(
			await box.findByText(/No hay espacio en el servidor/),
		).toBeInTheDocument();
	});

	it("removes the background", async () => {
		const { user, db } = await renderApp(URL, {
			db: {
				backgrounds: {
					p1: {
						kind: "image",
						url: "/api/v1/projects/p1/background?v=old",
					},
				},
			},
		});
		const box = await section();
		await user.click(await box.findByRole("button", { name: "Quitar fondo" }));
		await waitFor(() =>
			expect(writes(db).at(-1)).toMatchObject({
				method: "DELETE",
				path: "/projects/p1/background",
			}),
		);
		expect(await box.findByText("Sin fondo")).toBeInTheDocument();
		expect(db.backgrounds.p1).toBeUndefined();
	});
});
