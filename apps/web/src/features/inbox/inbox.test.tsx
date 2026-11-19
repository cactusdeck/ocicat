import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import {
	makeComment,
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import type { FakeNotice } from "../../testing/notificationHandlers";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime, server } from "../../testing/server";

const MIN = 60_000;
const notice = (n: number, over: Partial<FakeNotice> = {}): FakeNotice => ({
	id: `n${String(n).padStart(2, "0")}`,
	userId: "u1",
	workspaceId: "w1",
	kind: "mention",
	taskId: "t1",
	actorId: "u2",
	commentId: null,
	createdAt: Date.now() - (30 - n) * MIN,
	readAt: null,
	...over,
});

/** n01 closed (read), n02 mention, n03 assigned, n04 comment: three unread, newest first n04. */
const seed = () => ({
	failures: {} as FakeDb["failures"],
	statuses: makeStatuses("p1"),
	tasks: [
		makeTask({ number: 1, title: "Primera", statusId: "p1-s4" }),
		makeTask({ number: 2, title: "Segunda" }),
		makeTask({ number: 3, title: "Tercera" }),
	],
	comments: [
		makeComment({
			id: "c000001",
			taskId: "t3",
			authorId: "u2",
			body: "Mira esto, Ana",
		}),
	],
	notices: [
		notice(1, { kind: "status", readAt: Date.now() - MIN }),
		notice(2, { kind: "mention", taskId: "t1" }),
		notice(3, { kind: "assigned", taskId: "t2" }),
		notice(4, { kind: "comment", taskId: "t3", commentId: "c000001" }),
	],
});

const READ = "/workspaces/w1/notifications/read";
const LIST = "/workspaces/w1/notifications";
const reads = (db: FakeDb, path: string) => db.reads.filter((p) => p === path);
const posts = (db: FakeDb) =>
	db.calls.filter((c) => c.method === "POST" && c.path === READ);

const inboxLink = () => screen.findByRole("link", { name: /^Bandeja/ });
async function fire(rt: FakeRealtime, event: LiveEvent) {
	await act(async () => {
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		rt.event(event);
	});
}
const live = () => document.getElementById("pulso-live");
// The live region belongs to the document, not to a test: start each one without the last one's words.
afterEach(() => live()?.remove());

describe("the Bandeja link", () => {
	it("sits above Mis tareas with the number of unread notices, and goes to the page", async () => {
		const { user, path } = await renderApp("/w/acme", { db: seed() });
		const link = await inboxLink();
		await waitFor(() =>
			expect(within(link).getByText("3")).toBeInTheDocument(),
		);
		const links = within(
			screen.getByRole("navigation", { name: "Principal" }),
		).getAllByRole("link");
		const names = links.map((l) => l.textContent ?? "");
		expect(names.findIndex((n) => n.startsWith("Bandeja"))).toBeLessThan(
			names.findIndex((n) => n.startsWith("Mis tareas")),
		);
		await user.click(link);
		await screen.findByRole("heading", { level: 1, name: "Bandeja" });
		expect(path()).toBe("/w/acme/inbox");
		expect(link).toHaveAttribute("aria-current", "page");
	});

	it("is named with the number for screen readers, hides at 0 and shows 99+ above 99", async () => {
		const rt = installRealtime();
		const db = seed();
		await renderApp("/w/acme", { db });
		const link = await inboxLink();
		await waitFor(() =>
			expect(link).toHaveAccessibleName("Bandeja 3 sin leer"),
		);
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 120 });
		await waitFor(() =>
			expect(within(link).getByText("99+")).toBeInTheDocument(),
		);
		// The name starts with what is on screen (WCAG 2.5.3): "Bandeja 99+", not "Bandeja, 120".
		expect(link).toHaveAccessibleName("Bandeja 99+ sin leer");
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 0 });
		await waitFor(() => expect(link).toHaveAccessibleName("Bandeja"));
		expect(within(link).queryByText("0")).toBeNull();
	});

	it("changes with the notification event, without asking for the list", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme", { db: seed() });
		const link = await inboxLink();
		await waitFor(() =>
			expect(within(link).getByText("3")).toBeInTheDocument(),
		);
		db.notices.push(notice(5, { taskId: "t2" }));
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 4 });
		await waitFor(() =>
			expect(within(link).getByText("4")).toBeInTheDocument(),
		);
		expect(reads(db, LIST)).toHaveLength(0);
	});

	it("goes down, and the open list loses the title, when another person deletes the task it was about", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/inbox", { db: seed() });
		const link = await inboxLink();
		await waitFor(() =>
			expect(within(link).getByText("3")).toBeInTheDocument(),
		);
		await screen.findByRole("link", { name: "Tercera" });
		db.tasks = db.tasks.filter((t) => t.id !== "t3");
		await fire(rt, {
			type: "task",
			op: "deleted",
			workspaceId: "w1",
			projectId: "p1",
			taskId: "t3",
			ref: "PUL-3",
			actorId: "u2",
			at: 1,
		});
		await waitFor(() =>
			expect(within(link).getByText("2")).toBeInTheDocument(),
		);
		await waitFor(() =>
			expect(screen.queryByRole("link", { name: "Tercera" })).toBeNull(),
		);
	});

	it("ignores the event of another workspace", async () => {
		const rt = installRealtime();
		await renderApp("/w/acme", { db: seed() });
		const link = await inboxLink();
		await waitFor(() =>
			expect(within(link).getByText("3")).toBeInTheDocument(),
		);
		await fire(rt, { type: "notification", workspaceId: "other", unread: 9 });
		await new Promise((r) => setTimeout(r, 100));
		expect(within(link).getByText("3")).toBeInTheDocument();
	});
});

describe("the page", () => {
	it("lists the unread notices newest first with author, verb, project, reference, title and age", async () => {
		const { db } = await renderApp("/w/acme/inbox", { db: seed() });
		const list = await screen.findByRole("list", { name: "Avisos" });
		const rows = within(list).getAllByRole("listitem");
		expect(rows).toHaveLength(3);
		expect(rows[0]).toHaveTextContent("Beto Ruiz");
		expect(rows[0]).toHaveTextContent("comentó en");
		expect(rows[0]).toHaveTextContent("PUL-3");
		expect(rows[0]).toHaveTextContent("Tercera");
		expect(rows[0]).toHaveTextContent("Pulso");
		expect(rows[1]).toHaveTextContent("te asignó");
		expect(rows[1]).toHaveTextContent("Segunda");
		expect(rows[2]).toHaveTextContent("te mencionó en");
		expect(rows[2]).toHaveTextContent("hace 28 minutos");
		expect(
			within(rows[0] as HTMLElement).getByText(/hace \d+ minutos?/),
		).toBeTruthy();
		expect(db.reads).toContain(LIST);
		expect(document.title).toBe("Bandeja · Acme · Pulso");
	});

	it("filters between unread and all, the closed one only in all", async () => {
		const { user } = await renderApp("/w/acme/inbox", { db: seed() });
		await screen.findByRole("list", { name: "Avisos" });
		expect(screen.getByRole("button", { name: "No leídos" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(screen.queryByText("cerró")).toBeNull();
		await user.click(screen.getByRole("button", { name: "Todos" }));
		await waitFor(() =>
			expect(screen.getAllByRole("listitem")).toHaveLength(4),
		);
		expect(screen.getByText("cerró")).toBeInTheDocument();
	});

	it("says 'cerró' for a task that is done, 'canceló' for a canceled one and a plain 'cambió el estado de' when it is in neither now", async () => {
		const db = seed();
		db.tasks[0] = {
			...makeTask({ number: 1, title: "Primera" }),
			statusId: "p1-s5",
		};
		db.notices.push(notice(5, { kind: "status", taskId: "t2" }));
		const { user } = await renderApp("/w/acme/inbox", { db });
		await screen.findByRole("list", { name: "Avisos" });
		await user.click(screen.getByRole("button", { name: "Todos" }));
		await screen.findByText("canceló");
		expect(screen.getByText("cambió el estado de")).toBeInTheDocument();
		expect(screen.queryByText("cerró")).toBeNull();
	});

	it("says 'creó' for a task created in a project the person follows, with the way to it", async () => {
		const db = seed();
		db.notices.push(notice(5, { kind: "created", taskId: "t2" }));
		await renderApp("/w/acme/inbox", { db });
		await screen.findByRole("list", { name: "Avisos" });
		const row = (await screen.findByText("creó")).closest("li") as HTMLElement;
		expect(row).toHaveTextContent("Beto Ruiz creó");
		expect(within(row).getByRole("link", { name: "Segunda" })).toHaveAttribute(
			"href",
			"/w/acme/t/PUL-2",
		);
		expect(
			within(row).getByRole("button", {
				name: "Marcar como leído: Beto Ruiz creó PUL-2",
			}),
		).toBeInTheDocument();
	});

	it("says 'Alguien' when the author is gone and 'Una tarea que ya no puedes ver' without a link when the task is", async () => {
		const db = seed();
		db.notices.push(notice(5, { actorId: null, taskId: "t2" }));
		db.notices.push(notice(6, { taskId: "t1", actorId: "u2" }));
		const { user, db: fake } = await renderApp("/w/acme/inbox", { db });
		await screen.findByRole("list", { name: "Avisos" });
		expect(screen.getByText("Alguien")).toBeInTheDocument();
		// The task of the sixth is deleted meanwhile: it comes with no task, no author.
		fake.tasks = fake.tasks.filter((x) => x.id !== "t1");
		await user.click(screen.getByRole("button", { name: "Todos" }));
		await waitFor(() =>
			expect(
				screen.getAllByText("Una tarea que ya no puedes ver").length,
			).toBeGreaterThan(0),
		);
		const gone = screen.getAllByText(
			"Una tarea que ya no puedes ver",
		)[0] as HTMLElement;
		expect(gone.closest("a")).toBeNull();
		expect(gone.closest("li")?.querySelector("a")).toBeNull();
	});

	it("shows 'Estás al día' with nothing unread, and a different line in Todos when there is nothing at all", async () => {
		const db = { ...seed(), notices: [] as FakeNotice[] };
		const { user } = await renderApp("/w/acme/inbox", { db });
		await screen.findByText("Estás al día");
		await user.click(screen.getByRole("button", { name: "Todos" }));
		await screen.findByText("Todavía no tienes avisos");
	});

	it("shows an error with a retry when the list fails", async () => {
		const db = seed();
		db.failures[`GET ${LIST}`] = {
			status: 500,
			code: "internal",
			message: "boom",
		};
		const { user } = await renderApp("/w/acme/inbox", { db });
		await screen.findByRole("alert");
		delete db.failures[`GET ${LIST}`];
		await user.click(screen.getByRole("button", { name: "Reintentar" }));
		await screen.findByRole("list", { name: "Avisos" });
	});

	it("a guest sees only their own notices", async () => {
		const carla = makeUser({
			id: "u3",
			name: "Carla Mora",
			email: "c@example.com",
		});
		const db = {
			...seed(),
			users: [makeUser(), makeUser({ id: "u2", name: "Beto Ruiz" }), carla],
			members: {
				w1: [
					makeMember(makeUser(), "admin"),
					makeMember(makeUser({ id: "u2", name: "Beto Ruiz" }), "member"),
					makeMember(carla, "guest"),
				],
			},
			session: "u3",
			guestGrants: ["p1"],
		};
		db.notices.push(
			notice(9, { userId: "u3", taskId: "t2", kind: "assigned" }),
		);
		await renderApp("/w/acme/inbox", { db });
		const list = await screen.findByRole("list", { name: "Avisos" });
		expect(within(list).getAllByRole("listitem")).toHaveLength(1);
		expect(list).toHaveTextContent("Segunda");
		expect(list).not.toHaveTextContent("Tercera");
	});

	it("has no accessibility violations", async () => {
		await renderApp("/w/acme/inbox", { db: seed() });
		await screen.findByRole("list", { name: "Avisos" });
		await expectNoA11yViolations();
	});
});

describe("opening a notice", () => {
	it("opens the task in the side panel with its comment, marks it read once and lowers the number", async () => {
		const { user, db, path } = await renderApp("/w/acme/inbox", { db: seed() });
		const link = await inboxLink();
		await waitFor(() =>
			expect(within(link).getByText("3")).toBeInTheDocument(),
		);
		await user.click(await screen.findByRole("link", { name: "Tercera" }));
		const panel = await screen.findByRole("dialog");
		expect(path()).toBe("/w/acme/inbox?peek=PUL-3");
		await within(panel).findByText("Mira esto, Ana");
		await waitFor(() => expect(posts(db)).toHaveLength(1));
		expect(posts(db)[0]?.body).toEqual({ ids: ["n04"] });
		await waitFor(() =>
			expect(within(link).getByText("2")).toBeInTheDocument(),
		);
	});

	it("marks once when the same notice is opened twice in a row", async () => {
		const { user, db } = await renderApp("/w/acme/inbox", { db: seed() });
		const open = await screen.findByRole("link", { name: "Tercera" });
		await user.click(open);
		await screen.findByRole("dialog");
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await user.click(screen.getByRole("link", { name: "Tercera" }));
		await screen.findByRole("dialog");
		await new Promise((r) => setTimeout(r, 100));
		expect(posts(db)).toHaveLength(1);
	});

	it("opens with Enter and gives the focus back to the notice when the panel closes", async () => {
		const { user } = await renderApp("/w/acme/inbox", { db: seed() });
		const open = await screen.findByRole("link", { name: "Segunda" });
		open.focus();
		await user.keyboard("{Enter}");
		await screen.findByRole("dialog");
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() =>
			expect(screen.getByRole("link", { name: "Segunda" })).toHaveFocus(),
		);
	});

	it("keeps the notice in place (read) while the unread filter is on, and the number goes down at once", async () => {
		const { user } = await renderApp("/w/acme/inbox", { db: seed() });
		await user.click(await screen.findByRole("link", { name: "Tercera" }));
		await screen.findByRole("dialog");
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await new Promise((r) => setTimeout(r, 150));
		expect(screen.getAllByRole("listitem")).toHaveLength(3);
		expect(screen.getByRole("link", { name: "Tercera" })).toBeInTheDocument();
	});

	it("puts the notice back and the number up when marking fails", async () => {
		const db = seed();
		db.failures[`POST ${READ}`] = {
			status: 500,
			code: "internal",
			message: "boom",
		};
		const { user, db: fake } = await renderApp("/w/acme/inbox", { db });
		const link = await inboxLink();
		await waitFor(() =>
			expect(within(link).getByText("3")).toBeInTheDocument(),
		);
		await user.click(await screen.findByRole("link", { name: "Tercera" }));
		await screen.findByRole("dialog");
		await waitFor(() => expect(posts(fake)).toHaveLength(1));
		await waitFor(() =>
			expect(within(link).getByText("3")).toBeInTheDocument(),
		);
		expect(db.notices.find((n) => n.id === "n04")?.readAt).toBeNull();
		// The panel is still open over the page: look at the row behind it.
		const row = screen
			.getByRole("link", { name: "Tercera", hidden: true })
			.closest("li");
		expect(
			within(row as HTMLElement).getByRole("button", {
				hidden: true,
				name: /Marcar como leído/,
			}),
		).toBeInTheDocument();
	});

	it("'Marcar como leído' marks one notice without opening it and keeps the focus on the row", async () => {
		const { user, db } = await renderApp("/w/acme/inbox", { db: seed() });
		const row = (await screen.findByRole("link", { name: "Segunda" })).closest(
			"li",
		) as HTMLElement;
		await user.click(
			within(row).getByRole("button", { name: /Marcar como leído/ }),
		);
		await waitFor(() => expect(posts(db)).toHaveLength(1));
		expect(posts(db)[0]?.body).toEqual({ ids: ["n03"] });
		expect(screen.queryByRole("dialog")).toBeNull();
		await waitFor(() =>
			expect(
				within(row).queryByRole("button", { name: /Marcar como leído/ }),
			).toBeNull(),
		);
		expect(screen.getByRole("link", { name: "Segunda" })).toHaveFocus();
		const link = await inboxLink();
		await waitFor(() =>
			expect(within(link).getByText("2")).toBeInTheDocument(),
		);
	});

	it("'Marcar todo como leído' empties the unread list, hides the number and sends focus to the heading", async () => {
		const { user, db } = await renderApp("/w/acme/inbox", { db: seed() });
		await screen.findByRole("list", { name: "Avisos" });
		await user.click(
			screen.getByRole("button", { name: "Marcar todo como leído" }),
		);
		await waitFor(() => expect(posts(db)).toHaveLength(1));
		expect(posts(db)[0]?.body).toEqual({ all: true });
		await screen.findByText("Estás al día");
		const link = await inboxLink();
		expect(link).toHaveAccessibleName("Bandeja");
		expect(
			screen.getByRole("heading", { level: 1, name: "Bandeja" }),
		).toHaveFocus();
		expect(
			screen.getByRole("button", { name: "Marcar todo como leído" }),
		).toBeDisabled();
	});
});

describe("a new notice while the page is open", () => {
	it("appears on top, is announced, and the focus stays where it was", async () => {
		const rt = installRealtime();
		const db = seed();
		const { user } = await renderApp("/w/acme/inbox", { db });
		const second = await screen.findByRole("link", { name: "Segunda" });
		second.focus();
		await user.tab(); // somewhere else on the row
		const focused = document.activeElement;
		db.notices.push(
			notice(5, { kind: "mention", taskId: "t1", createdAt: Date.now() }),
		);
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 4 });
		await waitFor(() =>
			expect(screen.getAllByRole("listitem")).toHaveLength(4),
		);
		const first = screen.getAllByRole("listitem")[0] as HTMLElement;
		expect(first).toHaveTextContent("te mencionó en");
		expect(first).toHaveTextContent("PUL-1");
		await waitFor(() =>
			expect(live()).toHaveTextContent(
				"Nuevo aviso: Beto Ruiz te mencionó en PUL-1",
			),
		);
		expect(document.activeElement).toBe(focused);
	});

	it("announces only what is new, once", async () => {
		const rt = installRealtime();
		const db = seed();
		await renderApp("/w/acme/inbox", { db });
		await screen.findByRole("list", { name: "Avisos" });
		expect(live()?.textContent ?? "").not.toMatch(/Nuevo aviso/);
		db.notices.push(notice(5, { taskId: "t2", createdAt: Date.now() }));
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 4 });
		await waitFor(() =>
			expect(live()).toHaveTextContent(
				"Nuevo aviso: Beto Ruiz te mencionó en PUL-2",
			),
		);
		// Another event with nothing new: the region does not repeat it.
		if (live()) (live() as HTMLElement).textContent = "";
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 4 });
		await new Promise((r) => setTimeout(r, 300));
		expect(live()?.textContent ?? "").not.toMatch(/Nuevo aviso/);
	});

	it("says how many when several arrive together", async () => {
		const rt = installRealtime();
		const db = seed();
		await renderApp("/w/acme/inbox", { db });
		await screen.findByRole("list", { name: "Avisos" });
		db.notices.push(notice(5, { taskId: "t2", createdAt: Date.now() }));
		db.notices.push(notice(6, { taskId: "t1", createdAt: Date.now() }));
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 5 });
		await waitFor(() => expect(live()).toHaveTextContent("2 avisos nuevos"));
	});
});

describe("going there from the keyboard and the palette", () => {
	it("g then i goes to the inbox", async () => {
		const { user, path } = await renderApp("/w/acme", { db: seed() });
		await screen.findByRole("link", { name: /^Mis tareas/ });
		await user.keyboard("gi");
		await waitFor(() => expect(path()).toBe("/w/acme/inbox"));
		await screen.findByRole("heading", { level: 1, name: "Bandeja" });
	});

	it("the palette has 'Ir a la bandeja' with its keys", async () => {
		const { user, path } = await renderApp("/w/acme", { db: seed() });
		await screen.findByRole("link", { name: /^Mis tareas/ });
		await user.keyboard("{Control>}k{/Control}");
		const box = await screen.findByRole("combobox");
		await user.type(box, "bandeja");
		const option = await screen.findByRole("option", {
			name: /Ir a la bandeja/,
		});
		expect(option).toHaveTextContent("G");
		await user.keyboard("{Enter}");
		await waitFor(() => expect(path()).toBe("/w/acme/inbox"));
	});
});

describe("an empty list when the notice arrives", () => {
	it("announces the first notice of a page that opened on 'Estás al día'", async () => {
		const rt = installRealtime();
		const db = { ...seed(), notices: [] as FakeNotice[] };
		await renderApp("/w/acme/inbox", { db });
		await screen.findByText("Estás al día");
		db.notices.push(notice(5, { taskId: "t2", createdAt: Date.now() }));
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 1 });
		await waitFor(() =>
			expect(live()).toHaveTextContent(
				"Nuevo aviso: Beto Ruiz te mencionó en PUL-2",
			),
		);
		expect(screen.getAllByRole("listitem")).toHaveLength(1);
	});

	it("announces it after switching to a filter whose list is empty", async () => {
		const rt = installRealtime();
		const db = {
			...seed(),
			notices: [notice(1, { kind: "comment", readAt: Date.now() })],
		};
		const { user } = await renderApp("/w/acme/inbox", { db });
		await screen.findByText("Estás al día");
		await user.click(screen.getByRole("button", { name: "Todos" }));
		await screen.findByRole("list", { name: "Avisos" });
		await user.click(screen.getByRole("button", { name: "No leídos" }));
		await screen.findByText("Estás al día");
		db.notices.push(notice(5, { taskId: "t2", createdAt: Date.now() }));
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 1 });
		await waitFor(() =>
			expect(live()).toHaveTextContent(
				"Nuevo aviso: Beto Ruiz te mencionó en PUL-2",
			),
		);
	});
});

describe("the order of the unread number", () => {
	const UNREAD = "/api/v1/workspaces/w1/notifications/unread";
	const READ_URL = "/api/v1/workspaces/w1/notifications/read";
	const gate = () => {
		let release: () => void = () => {};
		const done = new Promise<void>((r) => {
			release = r;
		});
		return { done, release };
	};
	const badge = (n: string) =>
		waitFor(() =>
			expect(
				within(
					document.querySelector("a[href$='/inbox']") as HTMLElement,
				).getByText(n),
			).toBeInTheDocument(),
		);

	it("an event that arrives while the first request is in flight is not overwritten by its answer", async () => {
		const rt = installRealtime();
		await renderApp("/w/acme", { db: seed() });
		const link = await inboxLink();
		await badge("3");
		const held = gate();
		let hit = 0;
		server.use(
			http.get(UNREAD, async () => {
				hit++;
				await held.done;
				return HttpResponse.json({ unread: 4 });
			}),
		);
		// A drop and a reconnect make the page ask everything again.
		await act(async () => rt.drop());
		await waitFor(() => expect(hit).toBeGreaterThan(0), { timeout: 5000 });
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 5 });
		await badge("5");
		held.release();
		await new Promise((r) => setTimeout(r, 200));
		expect(within(link).getByText("5")).toBeInTheDocument();
	}, 10_000);

	it("two quick marks answered out of order leave the number of the latest one", async () => {
		const { user } = await renderApp("/w/acme/inbox", { db: seed() });
		await badge("3");
		const first = gate();
		const second = gate();
		const gates = [first, second];
		let n = 0;
		server.use(
			http.post(READ_URL, async () => {
				const index = n++;
				await (gates[index] as ReturnType<typeof gate>).done;
				return HttpResponse.json({ unread: index === 0 ? 2 : 1 });
			}),
		);
		const a = (await screen.findByRole("link", { name: "Segunda" })).closest(
			"li",
		) as HTMLElement;
		const b = (await screen.findByRole("link", { name: "Tercera" })).closest(
			"li",
		) as HTMLElement;
		await user.click(
			within(a).getByRole("button", { name: /Marcar como leído/ }),
		);
		await user.click(
			within(b).getByRole("button", { name: /Marcar como leído/ }),
		);
		await waitFor(() => expect(n).toBe(2));
		second.release();
		await new Promise((r) => setTimeout(r, 100));
		first.release();
		await new Promise((r) => setTimeout(r, 200));
		await badge("1");
	});

	it("the answer of a mark does not undo a newer creation event", async () => {
		const rt = installRealtime();
		const { user } = await renderApp("/w/acme/inbox", { db: seed() });
		await badge("3");
		const held = gate();
		server.use(
			http.post(READ_URL, async () => {
				await held.done;
				return HttpResponse.json({ unread: 2 });
			}),
		);
		const row = (await screen.findByRole("link", { name: "Segunda" })).closest(
			"li",
		) as HTMLElement;
		await user.click(
			within(row).getByRole("button", { name: /Marcar como leído/ }),
		);
		await badge("2");
		await fire(rt, { type: "notification", workspaceId: "w1", unread: 4 });
		await badge("4");
		held.release();
		await new Promise((r) => setTimeout(r, 200));
		await badge("4");
	});

	it("a request for the number already in flight does not undo marking one notice", async () => {
		const rt = installRealtime();
		const { user } = await renderApp("/w/acme/inbox", { db: seed() });
		await badge("3");
		const held = gate();
		let hit = 0;
		server.use(
			http.get(UNREAD, async () => {
				hit++;
				await held.done;
				return HttpResponse.json({ unread: 3 });
			}),
		);
		// Someone deletes a task: the number is asked again, and that answer is slow.
		await fire(rt, {
			type: "task",
			op: "deleted",
			workspaceId: "w1",
			projectId: "p1",
			taskId: "t99",
			ref: "PUL-99",
			actorId: "u2",
			at: 1,
		});
		await waitFor(() => expect(hit).toBe(1));
		// The mark itself answers late: between the click and its answer the number is the optimistic one.
		const marking = gate();
		server.use(
			http.post(READ_URL, async () => {
				await marking.done;
				return HttpResponse.json({ unread: 2 });
			}),
		);
		const row = (await screen.findByRole("link", { name: "Segunda" })).closest(
			"li",
		) as HTMLElement;
		await user.click(
			within(row).getByRole("button", { name: /Marcar como leído/ }),
		);
		await badge("2");
		held.release();
		await new Promise((r) => setTimeout(r, 200));
		await badge("2");
		marking.release();
		await new Promise((r) => setTimeout(r, 100));
		await badge("2");
	});

	it("the same for 'Marcar todo como leído': no '1 sin leer' left by a slow answer", async () => {
		const rt = installRealtime();
		const { user } = await renderApp("/w/acme/inbox", { db: seed() });
		await badge("3");
		const held = gate();
		let hit = 0;
		server.use(
			http.get(UNREAD, async () => {
				hit++;
				await held.done;
				return HttpResponse.json({ unread: 1 });
			}),
		);
		await fire(rt, {
			type: "task",
			op: "restored",
			workspaceId: "w1",
			projectId: "p1",
			taskId: "t99",
			ref: "PUL-99",
			actorId: "u2",
			at: 1,
		});
		await waitFor(() => expect(hit).toBe(1));
		await user.click(
			screen.getByRole("button", { name: "Marcar todo como leído" }),
		);
		await screen.findByText("Estás al día");
		held.release();
		await new Promise((r) => setTimeout(r, 200));
		expect(await inboxLink()).toHaveAccessibleName("Bandeja");
	});
});
