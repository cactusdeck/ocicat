import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { makeMember, makeTask, makeUser } from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";
import { draftsOf, forgetDrafts } from "./drafts";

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
});
const deleted = (actorId: string | null): LiveEvent => ({
	type: "task",
	op: "deleted",
	workspaceId: "w1",
	projectId: "p1",
	taskId: "t1",
	ref: "PUL-1",
	actorId,
	at: Date.now(),
});
async function otherDeletes(
	rt: FakeRealtime,
	db: { tasks: { id: string }[] },
	actorId: string | null = "u2",
) {
	db.tasks = db.tasks.filter((t) => t.id !== "t1");
	await act(async () => {
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		rt.event(deleted(actorId));
	});
}

afterEach(() => {
	document.getElementById("pulso-live")?.remove();
	forgetDrafts("t1");
});

describe("the task you have open is deleted by someone else", () => {
	it("in the side panel: says who, takes the focus to Cerrar, and closes with the focus somewhere real", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await screen.findByRole("dialog");
		await within(dialog).findByRole("heading", {
			name: "Preparar el lanzamiento",
		});
		await otherDeletes(rt, db);
		const message = await within(dialog).findByText(
			"Beto Ruiz borró esta tarea",
		);
		expect(dialog).toHaveAccessibleName("Beto Ruiz borró esta tarea");
		expect(message).toBeInTheDocument();
		const close = within(dialog).getByRole("button", { name: "Cerrar" });
		await waitFor(() => expect(close).toHaveFocus());
		await waitFor(() =>
			expect(document.getElementById("pulso-live")?.textContent).toBe(
				"Beto Ruiz borró esta tarea",
			),
		);
		await user.click(close);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(document.activeElement).not.toBe(document.body));
		expect(screen.queryByText("Preparar el lanzamiento")).toBeNull();
	});

	it("on its page: says who and Cerrar goes to the project with the focus on its heading", async () => {
		const rt = installRealtime();
		const { db, user, path } = await renderApp("/w/acme/t/PUL-1", {
			db: seed(),
		});
		await screen.findByRole("heading", {
			level: 1,
			name: "Preparar el lanzamiento",
		});
		await otherDeletes(rt, db);
		expect(
			await screen.findByText("Beto Ruiz borró esta tarea"),
		).toBeInTheDocument();
		const close = screen.getByRole("link", { name: "Cerrar" });
		await waitFor(() => expect(close).toHaveFocus());
		await user.click(close);
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL"));
		await waitFor(() =>
			expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
		);
	});

	it("says someone when the author is not known", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await screen.findByRole("heading", {
			level: 1,
			name: "Preparar el lanzamiento",
		});
		await otherDeletes(rt, db, null);
		expect(
			await screen.findByText("Alguien borró esta tarea"),
		).toBeInTheDocument();
	});

	it("keeps what was being typed, in a block that can be copied: description in the panel", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			await within(dialog).findByRole("button", { name: "Editar" }),
		);
		await user.type(
			within(dialog).getByRole("textbox", { name: "Descripción" }),
			"Un texto largo sin guardar",
		);
		await otherDeletes(rt, db);
		await within(dialog).findByText("Beto Ruiz borró esta tarea");
		const kept = within(dialog).getByRole("textbox", {
			name: "Descripción",
		}) as HTMLTextAreaElement;
		expect(kept.value).toBe("Un texto largo sin guardar");
		expect(kept.readOnly).toBe(true);
		expect(
			within(dialog).getByRole("button", { name: "Copiar Descripción" }),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(
				within(dialog).getByRole("button", { name: "Cerrar" }),
			).toHaveFocus(),
		);
	});

	it("keeps an unsent comment on the full page", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await user.type(
			await screen.findByRole("textbox", { name: "Comentario" }),
			"Mi comentario a medias",
		);
		await otherDeletes(rt, db);
		await screen.findByText("Beto Ruiz borró esta tarea");
		const kept = screen.getByRole("textbox", {
			name: "Comentario",
		}) as HTMLTextAreaElement;
		expect(kept.value).toBe("Mi comentario a medias");
		expect(kept.readOnly).toBe(true);
		expect(screen.getByRole("link", { name: "Cerrar" })).toHaveFocus();
	});

	it("keeps a title that was being typed", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await user.click(
			await screen.findByRole("button", { name: "Editar título" }),
		);
		const input = screen.getByRole("textbox", { name: "Título" });
		await user.clear(input);
		await user.type(input, "Un título nuevo a medias");
		await otherDeletes(rt, db);
		await screen.findByText("Beto Ruiz borró esta tarea");
		const kept = screen.getByRole("textbox", {
			name: "Título",
		}) as HTMLTextAreaElement;
		expect(kept.value).toBe("Un título nuevo a medias");
		expect(kept.readOnly).toBe(true);
	});

	it("forgets what it kept once the message is closed (panel and page)", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			await within(dialog).findByRole("button", { name: "Editar" }),
		);
		await user.type(
			within(dialog).getByRole("textbox", { name: "Descripción" }),
			"Texto que ya no importa",
		);
		await otherDeletes(rt, db);
		await within(dialog).findByText("Beto Ruiz borró esta tarea");
		expect(draftsOf("t1")).toHaveLength(1);
		await user.click(within(dialog).getByRole("button", { name: "Cerrar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(draftsOf("t1")).toEqual([]);
	});

	it("shows no block when nothing was being typed", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/t/PUL-1", { db: seed() });
		await screen.findByRole("heading", {
			level: 1,
			name: "Preparar el lanzamiento",
		});
		await otherDeletes(rt, db);
		await screen.findByText("Beto Ruiz borró esta tarea");
		expect(screen.queryByRole("textbox")).toBeNull();
	});
});
