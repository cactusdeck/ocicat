import type { LiveEvent } from "@ocicat/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { makeMember, makeTask, makeUser } from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const seed = () => ({
	users: [ana, beto],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
	tasks: [
		makeTask({ number: 1, title: "Prepare the launch" }),
		makeTask({ number: 2, title: "Write the notes" }),
	],
	descriptions: { t1: "Initial text" },
});
type Db = ReturnType<typeof seed> & {
	tasks: ReturnType<typeof makeTask>[];
	descriptions: Record<string, string>;
};

const event = (
	op: "updated" | "deleted",
	actorId: string | null = "u2",
	n = 1,
): LiveEvent => ({
	type: "task",
	op,
	workspaceId: "w1",
	projectId: "p1",
	taskId: `t${n}`,
	ref: `PUL-${n}`,
	actorId,
	at: Date.now(),
});
async function fire(rt: FakeRealtime, e: LiveEvent) {
	await act(async () => {
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		rt.event(e);
	});
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** What another person (or another tab) does: the server changes first, then it says so. */
async function otherChanges(
	rt: FakeRealtime,
	db: Db,
	change: { title?: string; description?: string },
	actorId = "u2",
) {
	const task = db.tasks.find((t) => t.id === "t1");
	if (task) {
		if (change.title) task.title = change.title;
		task.updatedAt = Date.now() + 1000;
	}
	if (change.description) db.descriptions.t1 = change.description;
	await fire(rt, event("updated", actorId));
}
const NOTICE = "Esta tarea cambió mientras editabas";
const notice = () => screen.queryByText(NOTICE, { selector: "span" });
const patches = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "PATCH" && c.path === "/tasks/t1");

afterEach(() => document.getElementById("ocicat-live")?.remove());

// The description editor's chunk loads on demand; once, before the tests.
beforeAll(() => import("./editor/RichEditor"), 30_000);

/** Clicks «Editar» and opens the description's Markdown source (the visual editor is the default). */
async function editAsMarkdown(user: { click(e: Element): Promise<void> }) {
	await user.click(await screen.findByRole("button", { name: "Editar" }));
	await user.click(await screen.findByRole("button", { name: "Markdown" }));
}

describe("a description draft", () => {
	it("is never overwritten by someone else's change: it stays, a notice says so, and saving still works", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await editAsMarkdown(user);
		const area = screen.getByRole("textbox", { name: "Descripción" });
		await user.clear(area);
		await user.type(area, "My draft");
		expect(notice()).toBeNull();
		await otherChanges(rt, db as unknown as Db, {
			description: "Beto's description",
			title: "Beto's title",
		});
		expect(
			await screen.findByText(NOTICE, { selector: "span" }),
		).toBeInTheDocument();
		// The page behind took the new title; the draft did not move.
		expect(
			await screen.findByRole("heading", { level: 1, name: "Beto's title" }),
		).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Descripción" })).toHaveValue(
			"My draft",
		);
		expect(screen.getByRole("textbox", { name: "Descripción" })).toHaveFocus();
		expect(document.getElementById("ocicat-live")?.textContent).toBe("");
		await waitFor(() =>
			expect(document.getElementById("ocicat-live")?.textContent).toBe(
				"Esta tarea cambió mientras editabas",
			),
		);
		// "Ver cambios" shows what is there now, next to the draft.
		await user.click(screen.getByRole("button", { name: "Ver cambios" }));
		const current = screen.getByRole("group", { name: "Versión actual" });
		expect(within(current).getByText("Beto's description")).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Descripción" })).toHaveValue(
			"My draft",
		);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({ description: "My draft" }),
		);
		await waitFor(() =>
			expect(screen.queryByRole("textbox", { name: "Descripción" })).toBeNull(),
		);
		expect(notice()).toBeNull();
	});

	it("shows the notice for your own change in another tab, and for nothing that is not a change", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await editAsMarkdown(user);
		await user.type(screen.getByRole("textbox", { name: "Descripción" }), "!");
		// Events that change nothing on the task (a comment, an old echo) bring no notice.
		await fire(rt, event("updated"));
		await fire(rt, { ...event("updated"), type: "comments" } as LiveEvent);
		await wait(500);
		expect(notice()).toBeNull();
		await otherChanges(
			rt,
			db as unknown as Db,
			{ title: "From another tab" },
			"u1",
		);
		expect(
			await screen.findByText(NOTICE, { selector: "span" }),
		).toBeInTheDocument();
	});

	it("does not say the task changed because of what you saved yourself while editing", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await editAsMarkdown(user);
		await user.type(screen.getByRole("textbox", { name: "Descripción" }), "!");
		await user.click(screen.getByRole("button", { name: "Editar título" }));
		const input = screen.getByRole("textbox", { name: "Título" });
		await user.clear(input);
		await user.type(input, "My own title{Enter}");
		await waitFor(() => expect(patches(db)).toHaveLength(1));
		await fire(rt, event("updated", "u1"));
		await wait(600);
		expect(
			await screen.findByRole("heading", { level: 1, name: "My own title" }),
		).toBeInTheDocument();
		expect(notice()).toBeNull();
		expect(screen.getByRole("textbox", { name: "Descripción" })).toHaveValue(
			"Initial text!",
		);
	});
});

describe("a title draft", () => {
	it("stays when someone else renames the task, with the notice and the current title on request", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await user.click(
			await screen.findByRole("button", { name: "Editar título" }),
		);
		const input = screen.getByRole("textbox", { name: "Título" });
		await user.clear(input);
		await user.type(input, "My title");
		await otherChanges(rt, db as unknown as Db, { title: "Beto's title" });
		expect(
			await screen.findByText(NOTICE, { selector: "span" }),
		).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Título" })).toHaveValue(
			"My title",
		);
		expect(screen.getByRole("textbox", { name: "Título" })).toHaveFocus();
		await user.click(screen.getByRole("button", { name: "Ver cambios" }));
		expect(
			within(screen.getByRole("group", { name: "Versión actual" })).getByText(
				"Beto's title",
			),
		).toBeInTheDocument();
		await user.click(screen.getByRole("textbox", { name: "Título" }));
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({ title: "My title" }),
		);
	});
});

describe("a comment draft", () => {
	it("keeps its text through changes of the task and new comments", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		const box = await screen.findByRole("textbox", { name: "Comentario" });
		await user.type(box, "What I type");
		await otherChanges(rt, db as unknown as Db, { title: "Another title" });
		await fire(rt, { ...event("updated"), type: "comments" } as LiveEvent);
		await screen.findByRole("heading", { level: 1, name: "Another title" });
		expect(screen.getByRole("textbox", { name: "Comentario" })).toHaveValue(
			"What I type",
		);
		expect(screen.getByRole("textbox", { name: "Comentario" })).toHaveFocus();
		expect(notice()).toBeNull();
	});
});
