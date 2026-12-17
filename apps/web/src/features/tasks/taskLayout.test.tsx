import type { InstanceDTO } from "@ocicat/shared";
import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setChunkImporterForTests } from "../../extensions/loader";
import type { WebParts } from "../../extensions/registry";
import { makeInstance, makeTask } from "../../testing/fixtures";
import { renderApp } from "../../testing/render";

const withExtension = (): InstanceDTO =>
	makeInstance({
		extension: {
			id: "sample",
			version: "1.0.0",
			web: "/ext/sample/0123456789ab/main.js",
		},
	});

/** A module that adds one section to every task, as an extension's chunk would. */
function moduleWithSection() {
	const register = vi.fn(
		async (): Promise<WebParts> => ({
			taskSections: [
				{
					id: "notes",
					element: ({ taskId }) => (
						<section aria-label="Module notes">Notes of {taskId}</section>
					),
				},
			],
		}),
	);
	setChunkImporterForTests(async () => ({ default: register }));
}

afterEach(() => {
	setChunkImporterForTests(null);
	vi.restoreAllMocks();
});

const tasks = () => [makeTask({ number: 1, title: "Prepare the launch" })];

describe("TaskLayout", () => {
	it("keeps the module's task sections in the document", async () => {
		moduleWithSection();
		await renderApp("/w/acme/t/PUL-1", {
			db: { instance: withExtension(), tasks: tasks() },
		});
		const notes = await screen.findByRole("region", { name: "Module notes" });
		expect(notes.closest("[data-task-document]")).not.toBeNull();
		expect(
			notes.closest('[role="complementary"]'),
			"not in the property column",
		).toBeNull();
		// Above the comments and the history, which close the document.
		const tabs = screen.getByRole("tablist", {
			name: "Comentarios y actividad",
		});
		expect(
			notes.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it("the header of the sheet has the switch, the full page, the menu and close; the page has «Volver» and copy link", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const sheet = within(await screen.findByRole("dialog"));
		expect(
			await sheet.findByRole("group", { name: "Cómo se abre" }),
		).toBeInTheDocument();
		expect(
			sheet.getByRole("link", { name: "Abrir página completa" }),
		).toHaveAttribute("href", "/w/acme/t/PUL-1");
		expect(
			sheet.getByRole("button", { name: "Más acciones" }),
		).toBeInTheDocument();
		expect(sheet.getByRole("button", { name: "Cerrar" })).toBeInTheDocument();
		expect(sheet.queryByRole("link", { name: "Volver" })).toBeNull();

		await user.click(
			sheet.getByRole("link", { name: "Abrir página completa" }),
		);
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "Prepare the launch",
			}),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Volver" })).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Copiar enlace" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Más acciones" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Cerrar" })).toBeNull();
		expect(
			screen.queryByRole("link", { name: "Abrir página completa" }),
		).toBeNull();
	});
});
