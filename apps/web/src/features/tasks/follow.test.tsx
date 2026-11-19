import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
/** Beto, a member who neither created nor was given the tasks (Ana, `u1`, created them all). */
const asBeto = {
	session: "u2",
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
};
const asGuest = {
	session: "u2",
	guestGrants: ["p1"],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
};
const tasks = () => [
	makeTask({ number: 1, title: "Preparar el lanzamiento" }),
	makeTask({ number: 2, title: "Escribir las notas" }),
];
const open = (db: Partial<FakeDb> = {}, route = "/w/acme/t/PUL-1") =>
	renderApp(route, { db: { tasks: tasks(), ...db } });
const heading = () =>
	screen.findByRole("heading", { level: 1, name: "Preparar el lanzamiento" });
const calls = (db: FakeDb, path: string) =>
	db.calls.filter((c) => c.path === path).map((c) => c.method);
async function fire(rt: FakeRealtime, event: LiveEvent) {
	await act(async () => {
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		rt.event(event);
	});
}

afterEach(() => document.getElementById("pulso-live")?.remove());

describe("following a task", () => {
	it("its creator follows it: 'Seguir esta tarea' (the name never changes), pressed, with what it brings", async () => {
		await open();
		await heading();
		const button = await screen.findByRole("button", {
			name: "Seguir esta tarea",
		});
		expect(button).toHaveAttribute("aria-pressed", "true");
		// The visible text is part of the name (WCAG 2.5.3); the state rides in aria-pressed.
		expect(button).toHaveTextContent(/^Seguir$/);
		expect(button).toHaveAccessibleDescription(
			/Sigues esta tarea: te avisamos cuando alguien comenta y cuando se termina o se cancela\. Si te asignan o te mencionan, te avisamos siempre\./,
		);
		expect(
			screen.getByRole("link", { name: "Elegir mis avisos" }),
		).toHaveAttribute("href", "/settings/profile#notifications");
		await expectNoA11yViolations();
	});

	it("in English: 'Follow this task', visible 'Follow', pressed while following", async () => {
		await renderApp("/w/acme/t/PUL-1", {
			db: { tasks: tasks(), users: [{ ...ana, locale: "en" }, beto] },
			locale: "en",
		});
		const button = await screen.findByRole("button", {
			name: "Follow this task",
		});
		expect(button).toHaveTextContent(/^Follow$/);
		expect(button).toHaveAttribute("aria-pressed", "true");
		expect(button).toHaveAccessibleDescription(/^You follow this task:/);
	});

	it("unfollows at once (muted on the server) and follows again", async () => {
		const { db, user } = await open({ latency: 150 });
		await heading();
		await user.click(
			await screen.findByRole("button", { name: "Seguir esta tarea" }),
		);
		// The screen does not wait for the answer.
		const follow = screen.getByRole("button", { name: "Seguir esta tarea" });
		expect(follow).toHaveAttribute("aria-pressed", "false");
		expect(follow).toHaveAccessibleDescription(
			/^Si la sigues, te avisamos cuando alguien comenta/,
		);
		await waitFor(() =>
			expect(db.subscriptions).toEqual([
				{ userId: "u1", targetType: "task", targetId: "t1", state: "muted" },
			]),
		);
		expect(calls(db, "/tasks/t1/subscription")).toEqual(["DELETE"]);
		await user.click(follow);
		expect(
			screen.getByRole("button", { name: "Seguir esta tarea" }),
		).toHaveAttribute("aria-pressed", "true");
		await waitFor(() => expect(db.subscriptions[0]?.state).toBe("following"));
		expect(calls(db, "/tasks/t1/subscription")).toEqual(["DELETE", "PUT"]);
	});

	it("goes back and says why when the server refuses", async () => {
		const { db, user } = await open({
			...asBeto,
			failures: {
				"PUT /tasks/t1/subscription": {
					status: 500,
					code: "internal",
					message: "Algo salió mal",
				},
			},
		});
		await heading();
		await user.click(
			await screen.findByRole("button", { name: "Seguir esta tarea" }),
		);
		expect(await screen.findByText("Algo salió mal")).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Seguir esta tarea" }),
			).toHaveAttribute("aria-pressed", "false"),
		);
		expect(db.subscriptions).toEqual([]);
	});

	it("someone who neither created nor was assigned it can follow it, with the keyboard", async () => {
		const { db, user } = await open(asBeto);
		await heading();
		const button = await screen.findByRole("button", {
			name: "Seguir esta tarea",
		});
		button.focus();
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(db.subscriptions).toEqual([
				{
					userId: "u2",
					targetType: "task",
					targetId: "t1",
					state: "following",
				},
			]),
		);
		const unfollow = screen.getByRole("button", {
			name: "Seguir esta tarea",
		});
		expect(unfollow).toHaveFocus();
		await user.keyboard(" ");
		await waitFor(() => expect(db.subscriptions[0]?.state).toBe("muted"));
	});

	it("a guest follows what they read", async () => {
		const { db, user } = await open(asGuest);
		await heading();
		const button = await screen.findByRole("button", {
			name: "Seguir esta tarea",
		});
		expect(button).toBeEnabled();
		await user.click(button);
		await waitFor(() =>
			expect(db.subscriptions[0]).toMatchObject({
				userId: "u2",
				state: "following",
			}),
		);
	});

	it("in an archived project the task can still be followed (it is reading)", async () => {
		const { db, user } = await open(
			{
				...asBeto,
				tasks: [
					makeTask({
						number: 1,
						ref: "OLD-1",
						projectId: "p3",
						statusId: "p3-s1",
						title: "Vieja",
					}),
				],
				statuses: makeStatuses("p3"),
			},
			"/w/acme/t/OLD-1",
		);
		await screen.findByRole("heading", { level: 1, name: "Vieja" });
		await user.click(
			await screen.findByRole("button", { name: "Seguir esta tarea" }),
		);
		await waitFor(() => expect(db.subscriptions[0]?.state).toBe("following"));
	});

	it("is in the side panel too", async () => {
		const { db, user } = await open(asBeto, "/w/acme/p/PUL/list?peek=PUL-2");
		const dialog = await screen.findByRole("dialog");
		await within(dialog).findByRole("heading", {
			level: 2,
			name: "Escribir las notas",
		});
		await user.click(
			await within(dialog).findByRole("button", { name: "Seguir esta tarea" }),
		);
		expect(
			within(dialog).getByRole("button", {
				name: "Seguir esta tarea",
			}),
		).toHaveAttribute("aria-pressed", "true");
		await waitFor(() =>
			expect(db.subscriptions[0]).toMatchObject({
				targetId: "t2",
				state: "following",
			}),
		);
		await expectNoA11yViolations();
	});

	it("a change made in another tab arrives live", async () => {
		const rt = installRealtime();
		const { db } = await open(asBeto);
		await heading();
		expect(
			await screen.findByRole("button", { name: "Seguir esta tarea" }),
		).toHaveAttribute("aria-pressed", "false");
		db.subscriptions.push({
			userId: "u2",
			targetType: "task",
			targetId: "t1",
			state: "following",
		});
		await fire(rt, {
			type: "subscription",
			workspaceId: "w1",
			projectId: "p1",
			taskId: "t1",
			at: Date.now(),
		});
		const button = screen.getByRole("button", { name: "Seguir esta tarea" });
		await waitFor(() => expect(button).toHaveAttribute("aria-pressed", "true"));
	});
});

describe("following a project", () => {
	const project = (db: Partial<FakeDb> = {}, key = "PUL") =>
		renderApp(`/w/acme/p/${key}/list`, { db: { tasks: tasks(), ...db } });

	it("from its header: follows and unfollows, saying what it brings", async () => {
		const { db, user } = await project();
		await screen.findByRole("heading", { level: 1, name: "Pulso" });
		const follow = await screen.findByRole("button", {
			name: "Seguir este proyecto",
		});
		expect(follow).toHaveAttribute("aria-pressed", "false");
		expect(follow).toHaveAccessibleDescription(
			/^Si lo sigues, te avisamos de sus tareas nuevas y de las que se terminan o se cancelan\. Si te asignan o te mencionan, te avisamos siempre\./,
		);
		await user.click(follow);
		const unfollow = screen.getByRole("button", {
			name: "Seguir este proyecto",
		});
		expect(unfollow).toHaveAttribute("aria-pressed", "true");
		expect(unfollow).toHaveAccessibleDescription(/^Sigues este proyecto:/);
		await waitFor(() =>
			expect(db.subscriptions).toEqual([
				{
					userId: "u1",
					targetType: "project",
					targetId: "p1",
					state: "following",
				},
			]),
		);
		await user.click(unfollow);
		// Unfollowing a project removes the row (there is no "muted" project).
		await waitFor(() => expect(db.subscriptions).toEqual([]));
		expect(calls(db, "/projects/p1/subscription")).toEqual(["PUT", "DELETE"]);
		expect(
			screen.getByRole("button", { name: "Seguir este proyecto" }),
		).toHaveAttribute("aria-pressed", "false");
		await expectNoA11yViolations();
	});

	it("a guest and an archived project can be followed too", async () => {
		const guest = await project(asGuest);
		await guest.user.click(
			await screen.findByRole("button", { name: "Seguir este proyecto" }),
		);
		await waitFor(() =>
			expect(guest.db.subscriptions[0]).toMatchObject({
				userId: "u2",
				targetId: "p1",
			}),
		);
		guest.view.unmount();
		const old = await project({ statuses: makeStatuses("p3") }, "OLD");
		await screen.findByRole("heading", { level: 1, name: "Archivo viejo" });
		await old.user.click(
			await screen.findByRole("button", { name: "Seguir este proyecto" }),
		);
		await waitFor(() =>
			expect(old.db.subscriptions[0]).toMatchObject({ targetId: "p3" }),
		);
	});

	it("goes back when the server refuses", async () => {
		const { db, user } = await project({
			failures: {
				"PUT /projects/p1/subscription": {
					status: 500,
					code: "internal",
					message: "Algo salió mal",
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Seguir este proyecto" }),
		);
		expect(await screen.findByText("Algo salió mal")).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Seguir este proyecto" }),
			).toHaveAttribute("aria-pressed", "false"),
		);
		expect(db.subscriptions).toEqual([]);
	});

	it("a change made in another tab arrives live", async () => {
		const rt = installRealtime();
		const { db } = await project();
		expect(
			await screen.findByRole("button", { name: "Seguir este proyecto" }),
		).toHaveAttribute("aria-pressed", "false");
		db.subscriptions.push({
			userId: "u1",
			targetType: "project",
			targetId: "p1",
			state: "following",
		});
		await fire(rt, {
			type: "subscription",
			workspaceId: "w1",
			projectId: "p1",
			taskId: null,
			at: Date.now(),
		});
		const button = screen.getByRole("button", { name: "Seguir este proyecto" });
		await waitFor(() => expect(button).toHaveAttribute("aria-pressed", "true"));
	});
});
