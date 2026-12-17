import type { LiveEvent } from "@ocicat/shared";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	makeComment,
	makeEvent,
	makeLabel,
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const asGuest = {
	session: "u2",
	guestGrants: ["p1"],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
};
const asMember = { session: "u2" };
const at = (n: number) => 1_700_000_000_000 + n * 60_000;
const id = (prefix: string, n: number) =>
	`${prefix}${String(n).padStart(6, "0")}`;
const open = (db: Record<string, unknown> = {}, ref = "PUL-1") =>
	renderApp(`/w/acme/t/${ref}`, {
		db: { tasks: [makeTask({ number: 1, title: "With history" })], ...db },
	});
const calls = (
	db: { calls: { method: string; path: string; body: unknown }[] },
	method: string,
	prefix = "/",
) => db.calls.filter((c) => c.method === method && c.path.startsWith(prefix));
const section = async () =>
	within(await screen.findByRole("region", { name: "Comentarios" }));
const showAll = async () =>
	fireEvent.click(await screen.findByRole("tab", { name: "Actividad" }));
/** The task page on the «Actividad» tab, where the history is. */
const openAll = async (db: Record<string, unknown> = {}, ref = "PUL-1") => {
	const result = await open(db, ref);
	await showAll();
	return result;
};
const composer = async () =>
	screen.findByRole("textbox", { name: "Comentario" });

describe("task history", () => {
	it("reads a status change with the names of both statuses", async () => {
		await openAll({
			events: [
				makeEvent({
					kind: "status",
					data: { from: "p1-s1", to: "p1-s2" },
				}),
			],
		});
		expect(
			await screen.findByText(
				"Ana Perez cambió el estado de Por hacer a En curso",
			),
		).toBeInTheDocument();
	});

	it("reads the names kept in the event, also after a status was renamed or deleted", async () => {
		await openAll({
			events: [
				makeEvent({
					kind: "status",
					data: {
						from: "gone-1",
						to: "gone-2",
						fromName: "En revisión",
						toName: "Ready to ship",
					},
				}),
			],
		});
		expect(
			await screen.findByText(
				"Ana Perez cambió el estado de En revisión a Ready to ship",
			),
		).toBeInTheDocument();
	});

	it("prefers the stored name over the current name of the status", async () => {
		await openAll({
			events: [
				makeEvent({
					kind: "status",
					data: {
						from: "p1-s1",
						to: "p1-s2",
						fromName: "Name from back then",
						toName: "Another from back then",
					},
				}),
			],
		});
		expect(
			await screen.findByText(
				"Ana Perez cambió el estado de Name from back then a Another from back then",
			),
		).toBeInTheDocument();
	});

	it("says a related task could not be loaded when the server fails, and 'not visible' only on 404", async () => {
		await openAll({
			tasks: [
				makeTask({ number: 1, title: "With history" }),
				makeTask({ number: 2, title: "Another task" }),
			],
			failures: {
				"GET /tasks/t2": {
					status: 500,
					code: "internal",
					message: "boom",
				},
			},
			events: [
				makeEvent({
					id: "e1",
					kind: "relation_added",
					data: { type: "blocks", taskId: "t2", direction: "outgoing" },
				}),
				makeEvent({
					id: "e2",
					kind: "relation_removed",
					createdAt: at(1),
					data: { type: "blocks", taskId: "zz-secret", direction: "incoming" },
				}),
			],
		});
		expect(await screen.findByText("no se pudo cargar")).toBeInTheDocument();
		expect(await screen.findByText("tarea no visible")).toBeInTheDocument();
	});

	it("reads in English and names a deleted status as deleted", async () => {
		await renderApp("/w/acme/t/PUL-1", {
			locale: "en",
			db: {
				users: [makeUser({ locale: "en" }), beto],
				tasks: [makeTask({ number: 1 })],
				events: [
					makeEvent({
						kind: "status",
						data: { from: "gone", to: "p1-s2" },
					}),
				],
			},
		});
		fireEvent.click(await screen.findByRole("tab", { name: "Activity" }));
		expect(
			await screen.findByText(
				"Ana Perez changed the status from (deleted) to En curso",
			),
		).toBeInTheDocument();
	});

	it("ends a line made through MCP with the client's name", async () => {
		await openAll({
			events: [
				makeEvent({
					id: "e000002",
					kind: "priority",
					via: "mcp",
					clientName: "Claude Code",
					data: { from: "none", to: "high" },
				}),
				makeEvent({
					id: "e000003",
					kind: "description",
					via: "mcp",
					createdAt: at(1),
				}),
			],
		});
		expect(
			await screen.findByText(
				"Ana Perez vía MCP (Claude Code) cambió la prioridad de Sin prioridad a Alta",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText("Ana Perez vía MCP editó la descripción"),
		).toBeInTheDocument();
	});

	it("names labels (also a deleted one, by the name kept in the history) and people", async () => {
		await openAll({
			labels: [makeLabel()],
			events: [
				makeEvent({ id: "e1", kind: "label_added", data: { labelId: "l1" } }),
				makeEvent({
					id: "e2",
					kind: "label_removed",
					createdAt: at(1),
					data: { labelId: "l9", name: "Old" },
				}),
				makeEvent({
					id: "e3",
					kind: "assignee_added",
					createdAt: at(2),
					data: { userId: "u2" },
				}),
				makeEvent({
					id: "e4",
					kind: "primary_assignee",
					createdAt: at(3),
					data: { from: null, to: "u2" },
				}),
			],
		});
		expect(
			await screen.findByText("Ana Perez añadió la etiqueta Bug"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Ana Perez quitó la etiqueta Old"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Ana Perez asignó la tarea a Beto Ruiz"),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"Ana Perez cambió el responsable principal de nadie a Beto Ruiz",
			),
		).toBeInTheDocument();
	});

	it("shows a relation to a task the viewer cannot read as a neutral chip, never as an id", async () => {
		await openAll({
			tasks: [
				makeTask({ number: 1, title: "With history" }),
				makeTask({ number: 2, title: "Another task" }),
			],
			events: [
				makeEvent({
					id: "e1",
					kind: "relation_added",
					data: { type: "blocks", taskId: "t2", direction: "outgoing" },
				}),
				makeEvent({
					id: "e2",
					kind: "relation_removed",
					createdAt: at(1),
					data: {
						type: "blocks",
						taskId: "zz-secret-id",
						direction: "incoming",
					},
				}),
			],
		});
		const link = await screen.findByRole("link", {
			name: /PUL-2 Another task/,
		});
		expect(link).toHaveAttribute("href", "/w/acme/t/PUL-2");
		const chip = await screen.findByText("tarea no visible");
		expect(chip.closest("a")).toBeNull();
		expect(document.body.textContent).not.toContain("zz-secret-id");
		expect(
			await screen.findByText(
				/Ana Perez quitó la relación «Bloqueada por» con/,
			),
		).toBeInTheDocument();
	});

	it("shows older first, newest last, and 'Ver anteriores' asks with the cursor without reordering", async () => {
		const events = Array.from({ length: 35 }, (_, i) =>
			makeEvent({
				id: id("e", i),
				kind: "title",
				createdAt: at(i),
				data: { from: `T${i}`, to: `T${i + 1}` },
			}),
		);
		const { db, user } = await openAll({ events });
		const list = await screen.findByRole("list", {
			name: "Comentarios e historial",
		});
		const titles = () =>
			within(list)
				.getAllByRole("listitem")
				.map((li) => /«T(\d+)»/.exec(li.textContent ?? "")?.[1]);
		await waitFor(() => expect(titles()).toHaveLength(30));
		// The newest 30 (T34 … T5), oldest on top.
		expect(titles()[0]).toBe("5");
		expect(titles().at(-1)).toBe("34");
		await user.click(screen.getByRole("button", { name: "Ver anteriores" }));
		await waitFor(() => expect(titles()).toHaveLength(35));
		expect(titles()).toEqual(Array.from({ length: 35 }, (_, i) => String(i)));
		const asked = db.reads.filter(
			(r) => r.startsWith("/tasks/t1/activity") && !r.includes("type="),
		);
		expect(asked[0]).not.toContain("cursor");
		expect(asked[1]).toContain("cursor=");
		expect(
			screen.queryByRole("button", { name: "Ver anteriores" }),
		).not.toBeInTheDocument();
		// The button that had the focus is gone: the section heading has it.
		await waitFor(() =>
			expect(screen.getByRole("heading", { name: "Actividad" })).toHaveFocus(),
		);
	});

	it("says so when the history cannot be loaded, and retries", async () => {
		const { db, user } = await openAll({
			failures: {
				"GET /tasks/t1/activity": {
					status: 500,
					code: "internal",
					message: "Falló",
				},
			},
		});
		await screen.findByText("No se pudo cargar la actividad.");
		expect(db.reads.length).toBeGreaterThan(0);
		await user.click(
			within(await screen.findByRole("alert")).getByRole("button", {
				name: "Reintentar",
			}),
		);
	});
});

describe("«Comentarios | Actividad» tabs", () => {
	afterEach(() => document.getElementById("ocicat-live")?.remove());

	const mixed = () => ({
		comments: Array.from({ length: 35 }, (_, i) =>
			makeComment({
				id: id("c", i),
				body: `Note ${i}`,
				createdAt: at(2 * i + 1),
			}),
		),
		events: [
			makeEvent({
				id: "e1",
				kind: "title",
				createdAt: at(100),
				data: { from: "Old", to: "With history" },
			}),
		],
	});
	const list = (name: string) => screen.findByRole("list", { name });
	const notes = (el: HTMLElement) =>
		within(el)
			.getAllByRole("listitem")
			.filter((li) => li.matches("[data-activity-id]"));

	it("Comentarios shows only comments and «Ver anteriores» asks for type=comment", async () => {
		const { db, user } = await open(mixed());
		expect(
			await screen.findByRole("tab", { name: "Comentarios", selected: true }),
		).toBeInTheDocument();
		const comments = await list("Comentarios");
		await waitFor(() => expect(notes(comments)).toHaveLength(30));
		expect(within(comments).queryByText(/cambió el título/)).toBeNull();
		await user.click(screen.getByRole("button", { name: "Ver anteriores" }));
		await waitFor(() => expect(notes(comments)).toHaveLength(35));
		const asked = db.reads.filter((r) => r.startsWith("/tasks/t1/activity"));
		expect(asked.every((r) => r.includes("type=comment"))).toBe(true);
		expect(asked[1]).toContain("cursor=");
	});

	it("Actividad shows comments and history together, as before", async () => {
		await openAll(mixed());
		const all = await list("Comentarios e historial");
		expect(
			await within(all).findByText(/cambió el título de «Old»/),
		).toBeInTheDocument();
		expect(within(all).getByText("Note 34")).toBeInTheDocument();
	});

	it("the box to comment is under Comentarios only", async () => {
		const { user } = await open();
		const box = await composer();
		await user.type(box, "Half a thought");
		await showAll();
		await screen.findByText("Todavía no hay actividad.");
		expect(
			screen.queryByRole("textbox", { name: "Comentario" }),
		).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("tab", { name: "Comentarios" }));
		// What was typed is still there when coming back.
		expect(await composer()).toHaveValue("Half a thought");
	});

	it("a comment sent shows in both tabs without reloading", async () => {
		const { user } = await open();
		await showAll();
		await screen.findByText("Todavía no hay actividad.");
		fireEvent.click(screen.getByRole("tab", { name: "Comentarios" }));
		await user.type(await composer(), "Fresh one");
		fireEvent.keyDown(await composer(), { key: "Enter", ctrlKey: true });
		expect(
			await within(await list("Comentarios")).findByText("Fresh one"),
		).toBeInTheDocument();
		await showAll();
		expect(
			await within(await list("Comentarios e historial")).findByText(
				"Fresh one",
			),
		).toBeInTheDocument();
	});

	it("a live comment from someone else lands in both tabs", async () => {
		const rt = installRealtime();
		const { db } = await open();
		await showAll();
		await screen.findByText("Todavía no hay actividad.");
		fireEvent.click(screen.getByRole("tab", { name: "Comentarios" }));
		await screen.findByText("Todavía no hay comentarios.");
		(db as unknown as { comments: unknown[] }).comments.push(
			makeComment({ id: "c9", authorId: "u2", body: "From Beto" }),
		);
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event({
				type: "comments",
				op: "updated",
				workspaceId: "w1",
				projectId: "p1",
				taskId: "t1",
				ref: "PUL-1",
				actorId: "u2",
				at: Date.now(),
			} as LiveEvent);
		});
		expect(
			await within(await list("Comentarios")).findByText("From Beto"),
		).toBeInTheDocument();
		await showAll();
		expect(
			await within(await list("Comentarios e historial")).findByText(
				"From Beto",
			),
		).toBeInTheDocument();
	});
});

describe("comments", () => {
	it("completes @an with arrows and Enter, and sends the mention as <@id>", async () => {
		const { db, user } = await open();
		const box = await composer();
		await user.click(box);
		await user.type(box, "@an");
		const options = await screen.findAllByRole("option");
		expect(options.map((o) => o.textContent)).toEqual(["Ana Perez"]);
		expect(box).toHaveAttribute("aria-activedescendant", options[0]?.id);
		await user.keyboard("{ArrowDown}{Enter}");
		expect(box).toHaveValue("@Ana Perez ");
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
		await user.type(box, "done");
		await user.click(screen.getByRole("button", { name: "Comentar" }));
		await waitFor(() =>
			expect(calls(db, "POST", "/tasks/t1/comments")).toHaveLength(1),
		);
		expect(calls(db, "POST", "/tasks/t1/comments")[0]?.body).toEqual({
			body: "<@u1> done",
		});
		// It shows with the person's name, the box is empty again and has the focus.
		const mine = (await section()).getByRole("listitem", { name: "Ana Perez" });
		expect(within(mine).getByText("@Ana Perez")).toHaveClass("mention");
		await waitFor(() => expect(box).toHaveValue(""));
		expect(box).toHaveFocus();
	});

	it("offers several people with arrows and Tab, and Escape closes the list", async () => {
		// An accented name: "@pe" finds it only if the picker ignores accents.
		const accented = makeUser({ name: "Ana Pérez" });
		const { db, user } = await open({
			members: {
				w1: [makeMember(accented, "admin"), makeMember(beto, "member")],
			},
		});
		const box = await composer();
		await user.click(box);
		await user.type(box, "@");
		const options = await screen.findAllByRole("option");
		expect(options.map((o) => o.textContent)).toEqual([
			"Ana Pérez",
			"Beto Ruiz",
		]);
		await user.keyboard("{ArrowDown}");
		expect(box).toHaveAttribute("aria-activedescendant", options[1]?.id);
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
		await user.type(box, "{Backspace}@pe");
		expect(await screen.findAllByRole("option")).toHaveLength(1);
		await user.keyboard("{Tab}");
		expect(box).toHaveValue("@Ana Pérez ");
		await user.type(box, "hello{Control>}{Enter}{/Control}");
		await waitFor(() =>
			expect(calls(db, "POST", "/tasks/t1/comments")[0]?.body).toEqual({
				body: "<@u1> hello",
			}),
		);
	});

	it("does not offer people without access to the project", async () => {
		const { user } = await open({
			members: {
				w1: [makeMember(ana, "admin"), makeMember(beto, "guest")],
			},
		});
		const box = await composer();
		await user.type(box, "@be");
		expect(await screen.findByText("Nadie coincide")).toBeInTheDocument();
		expect(screen.queryByRole("option")).not.toBeInTheDocument();
	});

	it("sends with Ctrl+Enter, locks the box while it is sent and gives the focus back", async () => {
		const { db, user } = await open({ latency: 300 });
		const box = await composer();
		await user.type(box, "Some **good** progress");
		fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
		await waitFor(() => expect(box).toBeDisabled());
		// A second press while sending changes nothing.
		fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
		await waitFor(() => expect(box).toBeEnabled());
		expect(calls(db, "POST", "/tasks/t1/comments")).toHaveLength(1);
		expect(box).toHaveValue("");
		expect(box).toHaveFocus();
		expect((await section()).getByText("good").tagName).toBe("STRONG");
	});

	it("keeps the text and says why when the server refuses the comment", async () => {
		const { user } = await open({
			failures: {
				"POST /tasks/t1/comments": {
					status: 422,
					code: "validation",
					message:
						"Solo puedes mencionar a personas con acceso a este proyecto",
				},
			},
		});
		const box = await composer();
		await user.type(box, "Hello");
		await user.click(screen.getByRole("button", { name: "Comentar" }));
		expect(
			await screen.findByText(
				"Solo puedes mencionar a personas con acceso a este proyecto",
			),
		).toBeInTheDocument();
		expect(box).toHaveValue("Hello");
		await waitFor(() => expect(box).toHaveFocus());
	});

	it("renders comments only as safe Markdown", async () => {
		await open({
			comments: [
				makeComment({
					body: 'hello <@u2> <img src=x onerror="alert(1)"> [x](javascript:alert(1)) ![p](https://evil.example/p.png)',
					mentionIds: ["u2"],
				}),
			],
		});
		const list = await screen.findByRole("list", { name: "Comentarios" });
		expect(await within(list).findByText("@Beto Ruiz")).toBeInTheDocument();
		expect(list.querySelector("img")).toBeNull();
		expect(list.querySelector("[onerror]")).toBeNull();
		expect(list.querySelector('a[href^="javascript"]')).toBeNull();
	});

	it("only the author edits, and an admin deletes other people's comments", async () => {
		await open({
			comments: [
				makeComment({
					id: "c1",
					body: "From Ana",
					authorId: "u1",
					createdAt: at(1),
				}),
				makeComment({
					id: "c2",
					body: "From Beto",
					authorId: "u2",
					createdAt: at(2),
				}),
			],
		});
		const betos = await screen.findByRole("listitem", { name: "Beto Ruiz" });
		expect(within(betos).queryByRole("button", { name: "Editar" })).toBeNull();
		expect(
			within(betos).getByRole("button", { name: "Eliminar" }),
		).toBeInTheDocument();
		const anas = screen.getByRole("listitem", { name: "Ana Perez" });
		expect(
			within(anas).getByRole("button", { name: "Editar" }),
		).toBeInTheDocument();
	});

	it("a member sees no Eliminar on other people's comments, only on their own", async () => {
		await open({
			...asMember,
			comments: [
				makeComment({
					id: "c1",
					body: "From Ana",
					authorId: "u1",
					createdAt: at(1),
				}),
				makeComment({
					id: "c2",
					body: "From Beto",
					authorId: "u2",
					createdAt: at(2),
				}),
			],
		});
		const anas = await screen.findByRole("listitem", { name: "Ana Perez" });
		expect(within(anas).queryByRole("button", { name: "Eliminar" })).toBeNull();
		expect(within(anas).queryByRole("button", { name: "Editar" })).toBeNull();
		const betos = screen.getByRole("listitem", { name: "Beto Ruiz" });
		expect(
			within(betos).getByRole("button", { name: "Eliminar" }),
		).toBeInTheDocument();
		expect(
			within(betos).getByRole("button", { name: "Editar" }),
		).toBeInTheDocument();
	});

	it("edits a comment with its mentions as names, marks it edited and returns the focus to Editar", async () => {
		const { db, user } = await open({
			comments: [
				makeComment({
					id: "c1",
					body: "<@u2> check this",
					mentionIds: ["u2"],
				}),
			],
		});
		await user.click(
			await (await section()).findByRole("button", { name: "Editar" }),
		);
		const box = await screen.findByRole("textbox", {
			name: "Editar comentario",
		});
		expect(box).toHaveValue("@Beto Ruiz check this");
		expect(box).toHaveFocus();
		await user.type(box, " now");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/comments/c1")).toHaveLength(1),
		);
		expect(calls(db, "PATCH", "/comments/c1")[0]?.body).toEqual({
			body: "<@u2> check this now",
		});
		expect(await screen.findByText("(editado)")).toBeInTheDocument();
		expect(
			screen.queryByRole("textbox", { name: "Editar comentario" }),
		).toBeNull();
		const activity = await section();
		await waitFor(() =>
			expect(activity.getByRole("button", { name: "Editar" })).toHaveFocus(),
		);
	});

	it("saves an edit of a comment whose mention the editor cannot name, keeping it as it was", async () => {
		const { db, user } = await open({
			comments: [
				makeComment({
					id: "c1",
					body: "<@ghost> look at this",
					mentionIds: ["ghost"],
				}),
			],
		});
		await user.click(
			await (await section()).findByRole("button", { name: "Editar" }),
		);
		const box = await screen.findByRole("textbox", {
			name: "Editar comentario",
		});
		expect(box).toHaveValue("<@ghost> look at this");
		await user.type(box, " now");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/comments/c1")).toHaveLength(1),
		);
		expect(calls(db, "PATCH", "/comments/c1")[0]?.body).toEqual({
			body: "<@ghost> look at this now",
		});
		expect(await screen.findByText("(editado)")).toBeInTheDocument();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("cancels an edit with Escape without a request", async () => {
		const { db, user } = await open({
			comments: [makeComment({ id: "c1", body: "Texto" })],
		});
		await user.click(
			await (await section()).findByRole("button", { name: "Editar" }),
		);
		await user.type(
			await screen.findByRole("textbox", { name: "Editar comentario" }),
			" change{Escape}",
		);
		expect(
			screen.queryByRole("textbox", { name: "Editar comentario" }),
		).toBeNull();
		expect(screen.getByText("Texto")).toBeInTheDocument();
		expect(calls(db, "PATCH")).toHaveLength(0);
		const activity = await section();
		await waitFor(() =>
			expect(activity.getByRole("button", { name: "Editar" })).toHaveFocus(),
		);
	});

	it("asks before deleting; cancelling returns the focus, confirming sends it to the heading with a notice", async () => {
		const { db, user } = await open({
			comments: [
				makeComment({ id: "c1", body: "Delete this", createdAt: at(1) }),
				makeComment({ id: "c2", body: "Leave this", createdAt: at(2) }),
			],
		});
		const first = (
			await (await section()).findAllByRole("button", { name: "Eliminar" })
		)[0];
		if (!first) throw new Error("no delete button");
		await user.click(first);
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(first).toHaveFocus());
		expect(calls(db, "DELETE", "/comments")).toHaveLength(0);

		await user.click(first);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Eliminar",
			}),
		);
		await waitFor(() =>
			expect(calls(db, "DELETE", "/comments/c1")).toHaveLength(1),
		);
		await waitFor(() =>
			expect(screen.queryByText("Delete this")).not.toBeInTheDocument(),
		);
		expect(await screen.findByText("Comentario eliminado")).toBeInTheDocument();
		expect(screen.getByText("Leave this")).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.getByRole("heading", { level: 1, name: "With history" }),
			).toHaveFocus(),
		);
	});

	it("reacts with the menu, takes it back with the button, and the focus stays on a control", async () => {
		const { db, user } = await open({
			comments: [makeComment({ id: "c1", body: "Reacciona" })],
		});
		await user.click(
			await screen.findByRole("button", { name: "Añadir reacción" }),
		);
		await user.click(
			await screen.findByRole("menuitemcheckbox", { name: "Me gusta" }),
		);
		await waitFor(() =>
			expect(calls(db, "PUT", "/comments/c1/reactions")).toHaveLength(1),
		);
		expect(calls(db, "PUT")[0]?.path).toBe("/comments/c1/reactions/%2B1");
		const pressed = await screen.findByRole("button", { name: /^Me gusta/ });
		expect(pressed).toHaveAttribute("aria-pressed", "true");
		expect(pressed).toHaveTextContent("1");
		// The visible count must be part of the accessible name (axe label-content-name-mismatch), so the name
		// comes from the content, not from an aria-label that leaves the count out.
		expect(pressed).not.toHaveAttribute("aria-label");
		expect(pressed).toHaveAccessibleName(/^Me gusta\s*1$/);
		await user.click(pressed);
		await waitFor(() =>
			expect(calls(db, "DELETE", "/comments/c1/reactions")).toHaveLength(1),
		);
		await waitFor(() =>
			expect(screen.queryByRole("button", { name: /^Me gusta/ })).toBeNull(),
		);
		// The reaction's button is gone: the focus went to the add button, not to the page body.
		expect(
			screen.getByRole("button", { name: "Añadir reacción" }),
		).toHaveFocus();
	});

	it("shows other people's reactions unpressed, and joining one adds mine", async () => {
		const { db, user } = await open({
			comments: [
				makeComment({
					id: "c1",
					reactions: [{ reaction: "heart", userIds: ["u2"] }],
				}),
			],
		});
		const heart = await screen.findByRole("button", { name: /^Corazón/ });
		expect(heart).toHaveAttribute("aria-pressed", "false");
		expect(heart).toHaveTextContent("1");
		await user.click(heart);
		await waitFor(() => expect(heart).toHaveAttribute("aria-pressed", "true"));
		expect(heart).toHaveTextContent("2");
		expect(calls(db, "PUT")[0]?.path).toBe("/comments/c1/reactions/heart");
	});

	it("names who reacted in the accessible description, not only in the title", async () => {
		await open({
			comments: [
				makeComment({
					id: "c1",
					reactions: [{ reaction: "heart", userIds: ["u2", "u1"] }],
				}),
			],
		});
		const heart = await screen.findByRole("button", { name: /^Corazón/ });
		expect(heart).toHaveAccessibleDescription(
			/Reaccionaron: Beto Ruiz, Ana Perez/,
		);
		expect(heart).toHaveAccessibleDescription(/2/);
	});

	it("puts a reaction back when the server refuses it", async () => {
		const { user } = await open({
			comments: [
				makeComment({
					id: "c1",
					reactions: [{ reaction: "heart", userIds: ["u2"] }],
				}),
			],
			failures: {
				"PUT /comments/c1/reactions/heart": {
					status: 500,
					code: "internal",
					message: "Falló",
				},
			},
		});
		const heart = await screen.findByRole("button", { name: /^Corazón/ });
		await user.click(heart);
		expect(await screen.findByText("Falló")).toBeInTheDocument();
		expect(heart).toHaveAttribute("aria-pressed", "false");
		expect(heart).toHaveTextContent("1");
	});

	it("passes the section's accessibility checks with the mention list open", async () => {
		const { user } = await open({
			comments: [
				makeComment({
					id: "c1",
					reactions: [{ reaction: "rocket", userIds: ["u1"] }],
				}),
			],
			events: [makeEvent()],
		});
		const box = await composer();
		await user.type(box, "@");
		await screen.findByRole("listbox");
		await expectNoA11yViolations();
	});
});

describe("people with the same name", () => {
	const twin = makeUser({
		id: "u3",
		name: "Ana Perez",
		email: "ana2@example.com",
	});
	const twins = {
		users: [ana, beto, twin],
		members: {
			w1: [
				makeMember(ana, "admin"),
				makeMember(beto, "member"),
				makeMember(twin, "member"),
			],
		},
	};

	it("tells them apart in the list and mentions the chosen one", async () => {
		const { db, user } = await open(twins);
		const box = await composer();
		await user.type(box, "@ana");
		const options = await screen.findAllByRole("option");
		expect(options.map((o) => o.textContent)).toEqual([
			"Ana Perez",
			"Ana Perez (2)",
		]);
		await user.keyboard("{ArrowDown}{Enter}");
		expect(box).toHaveValue("@Ana Perez (2) ");
		await user.type(box, "{Control>}{Enter}{/Control}");
		await waitFor(() =>
			expect(calls(db, "POST", "/tasks/t1/comments")[0]?.body).toEqual({
				body: "<@u3>",
			}),
		);
	});

	it("opens a comment that mentions both with two different labels and saves the same two", async () => {
		const { db, user } = await open({
			...twins,
			comments: [
				makeComment({
					id: "c1",
					body: "<@u1> and <@u3>",
					mentionIds: ["u1", "u3"],
				}),
			],
		});
		await user.click(
			await (await section()).findByRole("button", { name: "Editar" }),
		);
		const box = await screen.findByRole("textbox", {
			name: "Editar comentario",
		});
		expect(box).toHaveValue("@Ana Perez and @Ana Perez (2)");
		await user.type(box, " ok");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/comments/c1")[0]?.body).toEqual({
				body: "<@u1> and <@u3> ok",
			}),
		);
	});
});

describe("who can write", () => {
	it("a guest comments and reacts, but edits nothing of other people's", async () => {
		const { db, user } = await open({
			...asGuest,
			comments: [makeComment({ id: "c1", body: "From Ana" })],
		});
		const anas = await screen.findByRole("listitem", { name: "Ana Perez" });
		expect(within(anas).queryByRole("button", { name: "Editar" })).toBeNull();
		expect(within(anas).queryByRole("button", { name: "Eliminar" })).toBeNull();
		await user.click(
			within(anas).getByRole("button", { name: "Añadir reacción" }),
		);
		await user.click(
			await screen.findByRole("menuitemcheckbox", { name: "Corazón" }),
		);
		await waitFor(() => expect(calls(db, "PUT")).toHaveLength(1));
		await user.type(await composer(), "Thanks");
		await user.click(screen.getByRole("button", { name: "Comentar" }));
		await waitFor(() =>
			expect(calls(db, "POST", "/tasks/t1/comments")[0]?.body).toEqual({
				body: "Thanks",
			}),
		);
		// Their own comment can be edited and deleted.
		const own = await screen.findByRole("listitem", { name: "Beto Ruiz" });
		expect(
			within(own).getByRole("button", { name: "Editar" }),
		).toBeInTheDocument();
		expect(
			within(own).getByRole("button", { name: "Eliminar" }),
		).toBeInTheDocument();
	});

	it("an archived project is read-only: no box, no reacting, no edit or delete", async () => {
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
				comments: [
					makeComment({
						id: "c1",
						taskId: "o1",
						body: "Ancient",
						reactions: [{ reaction: "heart", userIds: ["u2"] }],
					}),
				],
			},
		});
		expect(await screen.findByText("Ancient")).toBeInTheDocument();
		expect(await screen.findByRole("note")).toHaveTextContent(
			"proyecto está archivado",
		);
		expect(screen.queryByRole("textbox", { name: "Comentario" })).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Añadir reacción" }),
		).toBeNull();
		const activity = await section();
		expect(activity.queryByRole("button", { name: "Editar" })).toBeNull();
		expect(activity.queryByRole("button", { name: "Eliminar" })).toBeNull();
		expect(activity.getByRole("button", { name: /^Corazón/ })).toBeDisabled();
	});
});
