import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeStatuses, makeTask } from "../../testing/fixtures";
import { renderApp } from "../../testing/render";

const open = (db: Record<string, unknown> = {}) =>
	renderApp("/w/acme/t/PUL-1", {
		db: { tasks: [makeTask({ number: 1, title: "With attachments" })], ...db },
	});
const uploads = (db: { calls: { path: string; body: unknown }[] }) =>
	db.calls.filter((c) => c.path === "/tasks/t1/attachments");
const file = (name: string, size?: number) => {
	const f = new File(["data"], name, { type: "text/plain" });
	if (size !== undefined) Object.defineProperty(f, "size", { value: size });
	return f;
};
/** What the browser hands over when files are dragged from the desktop and let go. */
const drop = (zone: HTMLElement, files: File[]) => {
	const dataTransfer = { files, types: ["Files"], dropEffect: "none" };
	fireEvent.dragEnter(zone, { dataTransfer });
	fireEvent.dragOver(zone, { dataTransfer });
	fireEvent.drop(zone, { dataTransfer });
};

describe("attachment drop zone", () => {
	it("dropping two files uploads both, in order", async () => {
		const { db } = await open();
		const zone = await screen.findByTestId("attachment-drop");
		drop(zone, [file("first.txt"), file("second.txt")]);
		expect(
			await screen.findByRole("link", { name: "second.txt" }),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "first.txt" })).toBeInTheDocument();
		expect(uploads(db).map((c) => (c.body as { name: string }).name)).toEqual([
			"first.txt",
			"second.txt",
		]);
	});

	it("lights up while files are dragged over it", async () => {
		await open();
		const zone = await screen.findByTestId("attachment-drop");
		const dataTransfer = { files: [], types: ["Files"], dropEffect: "none" };
		fireEvent.dragEnter(zone, { dataTransfer });
		expect(zone).toHaveAttribute("data-over");
		fireEvent.dragLeave(zone, { dataTransfer });
		expect(zone).not.toHaveAttribute("data-over");
	});

	it("choosing files with the button uploads them", async () => {
		const { db, user } = await open();
		await screen.findByRole("button", { name: "Elegir archivos" });
		await user.upload(
			(await screen.findByTestId("attachment-input")) as HTMLInputElement,
			[file("a.txt"), file("b.txt")],
		);
		await waitFor(() => expect(uploads(db)).toHaveLength(2));
		expect(await screen.findByRole("link", { name: "b.txt" })).toBeVisible();
	});

	it("read-only shows no drop zone", async () => {
		await renderApp("/w/acme/t/OLD-1", {
			db: {
				statuses: makeStatuses("p3"),
				tasks: [
					makeTask({
						id: "o1",
						number: 1,
						ref: "OLD-1",
						projectId: "p3",
						statusId: "p3-s1",
						title: "Archived one",
					}),
				],
			},
		});
		expect(await screen.findByText("Sin adjuntos")).toBeInTheDocument();
		expect(screen.queryByTestId("attachment-drop")).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Elegir archivos" }),
		).toBeNull();
	});

	it("a file over 25 MB is refused with its name", async () => {
		const { db } = await open();
		const zone = await screen.findByTestId("attachment-drop");
		drop(zone, [file("huge.zip", 26 * 1024 * 1024), file("small.txt")]);
		expect(
			await screen.findByText("huge.zip pesa más de 25 MB y no se subió"),
		).toBeInTheDocument();
		await waitFor(() => expect(uploads(db)).toHaveLength(1));
		expect(uploads(db)[0]?.body).toMatchObject({ name: "small.txt" });
	});
});
