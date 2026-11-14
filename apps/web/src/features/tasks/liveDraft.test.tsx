import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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
		makeTask({ number: 1, title: "Preparar el lanzamiento" }),
		makeTask({ number: 2, title: "Escribir las notas" }),
	],
	descriptions: { t1: "Texto inicial" },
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

afterEach(() => document.getElementById("pulso-live")?.remove());

describe("a description draft", () => {
	it("is never overwritten by someone else's change: it stays, a notice says so, and saving still works", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const area = screen.getByRole("textbox", { name: "Descripción" });
		await user.clear(area);
		await user.type(area, "Mi borrador");
		expect(notice()).toBeNull();
		await otherChanges(rt, db as unknown as Db, {
			description: "Descripción de Beto",
			title: "Título de Beto",
		});
		expect(
			await screen.findByText(NOTICE, { selector: "span" }),
		).toBeInTheDocument();
		// The page behind took the new title; the draft did not move.
		expect(
			await screen.findByRole("heading", { level: 1, name: "Título de Beto" }),
		).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Descripción" })).toHaveValue(
			"Mi borrador",
		);
		expect(screen.getByRole("textbox", { name: "Descripción" })).toHaveFocus();
		expect(document.getElementById("pulso-live")?.textContent).toBe("");
		await waitFor(() =>
			expect(document.getElementById("pulso-live")?.textContent).toBe(
				"Esta tarea cambió mientras editabas",
			),
		);
		// "Ver cambios" shows what is there now, next to the draft.
		await user.click(screen.getByRole("button", { name: "Ver cambios" }));
		const current = screen.getByRole("group", { name: "Versión actual" });
		expect(
			within(current).getByText("Descripción de Beto"),
		).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Descripción" })).toHaveValue(
			"Mi borrador",
		);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({ description: "Mi borrador" }),
		);
		await waitFor(() =>
			expect(screen.queryByRole("textbox", { name: "Descripción" })).toBeNull(),
		);
		expect(notice()).toBeNull();
	});

	it("shows the notice for your own change in another tab, and for nothing that is not a change", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		await user.type(screen.getByRole("textbox", { name: "Descripción" }), "!");
		// Events that change nothing on the task (a comment, an old echo) bring no notice.
		await fire(rt, event("updated"));
		await fire(rt, { ...event("updated"), type: "comments" } as LiveEvent);
		await wait(500);
		expect(notice()).toBeNull();
		await otherChanges(
			rt,
			db as unknown as Db,
			{ title: "Desde otra pestaña" },
			"u1",
		);
		expect(
			await screen.findByText(NOTICE, { selector: "span" }),
		).toBeInTheDocument();
	});

	it("does not say the task changed because of what you saved yourself while editing", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		await user.type(screen.getByRole("textbox", { name: "Descripción" }), "!");
		await user.click(screen.getByRole("button", { name: "Editar título" }));
		const input = screen.getByRole("textbox", { name: "Título" });
		await user.clear(input);
		await user.type(input, "Título mío{Enter}");
		await waitFor(() => expect(patches(db)).toHaveLength(1));
		await fire(rt, event("updated", "u1"));
		await wait(600);
		expect(
			await screen.findByRole("heading", { level: 1, name: "Título mío" }),
		).toBeInTheDocument();
		expect(notice()).toBeNull();
		expect(screen.getByRole("textbox", { name: "Descripción" })).toHaveValue(
			"Texto inicial!",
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
		await user.type(input, "Mi título");
		await otherChanges(rt, db as unknown as Db, { title: "Título de Beto" });
		expect(
			await screen.findByText(NOTICE, { selector: "span" }),
		).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Título" })).toHaveValue(
			"Mi título",
		);
		expect(screen.getByRole("textbox", { name: "Título" })).toHaveFocus();
		await user.click(screen.getByRole("button", { name: "Ver cambios" }));
		expect(
			within(screen.getByRole("group", { name: "Versión actual" })).getByText(
				"Título de Beto",
			),
		).toBeInTheDocument();
		await user.click(screen.getByRole("textbox", { name: "Título" }));
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({ title: "Mi título" }),
		);
	});
});

describe("a comment draft", () => {
	it("keeps its text through changes of the task and new comments", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		const box = await screen.findByRole("textbox", { name: "Comentario" });
		await user.type(box, "Lo que escribo");
		await otherChanges(rt, db as unknown as Db, { title: "Otro título" });
		await fire(rt, { ...event("updated"), type: "comments" } as LiveEvent);
		await screen.findByRole("heading", { level: 1, name: "Otro título" });
		expect(screen.getByRole("textbox", { name: "Comentario" })).toHaveValue(
			"Lo que escribo",
		);
		expect(screen.getByRole("textbox", { name: "Comentario" })).toHaveFocus();
		expect(notice()).toBeNull();
	});
});
