import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LiveEvent, PresenceScope } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const others = ["Beto Ruiz", "Carla Mora", "Dani Soto", "Eva Gil", "Fito Paz"];
const people = [
	ana,
	...others.map((name, i) =>
		makeUser({
			id: `u${i + 2}`,
			name,
			email: `p${i + 2}@example.com`,
		}),
	),
];
const seed = (count = 6) => ({
	users: people.slice(0, count),
	members: {
		w1: people.slice(0, count).map((u) => makeMember(u, "member")),
	},
	statuses: makeStatuses("p1"),
	tasks: [
		makeTask({ number: 1, title: "Primera" }),
		makeTask({ number: 3, title: "Tercera" }),
	],
});

const hereMessages = (rt: FakeRealtime) =>
	rt.received.filter((m) => m.kind === "here");
const lastHere = (rt: FakeRealtime) =>
	(hereMessages(rt).at(-1) as { scopes: PresenceScope[] } | undefined)?.scopes;
const presence = (scope: PresenceScope, ids: string[]): LiveEvent => ({
	type: "presence",
	scope,
	people: ids.map((userId, i) => ({ userId, since: i + 1 })),
});
async function fire(rt: FakeRealtime, event: LiveEvent) {
	await act(async () => {
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		rt.event(event);
	});
}

describe("what this tab announces", () => {
	it("sends the project, then the task of the open panel, and takes it back when the panel closes", async () => {
		const rt = installRealtime();
		const { user } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await waitFor(() => expect(lastHere(rt)).toEqual([{ projectId: "p1" }]));
		await user.click(await screen.findByRole("link", { name: "Tercera" }));
		await screen.findByRole("dialog");
		await waitFor(() =>
			expect(lastHere(rt)).toEqual([{ projectId: "p1" }, { taskId: "t3" }]),
		);
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(lastHere(rt)).toEqual([{ projectId: "p1" }]));
	});

	it("the full task page announces its project and itself", async () => {
		const rt = installRealtime();
		await renderApp("/w/acme/t/PUL-3", { db: seed() });
		await waitFor(() =>
			expect(lastHere(rt)).toEqual([{ projectId: "p1" }, { taskId: "t3" }]),
		);
	});

	it("never sends the same thing twice and waits for a quiet moment", async () => {
		const rt = installRealtime();
		const { user } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await waitFor(() => expect(lastHere(rt)).toBeDefined());
		const before = hereMessages(rt).length;
		// Open and close the panel quickly: the project is the same, so nothing new goes out.
		await user.click(await screen.findByRole("link", { name: "Primera" }));
		await screen.findByRole("dialog");
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await new Promise((r) => setTimeout(r, 600));
		expect(hereMessages(rt).length).toBe(before);
	});

	it("says it looks at nothing when the tab is hidden, and says where it is again when shown", async () => {
		const rt = installRealtime();
		await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await waitFor(() => expect(lastHere(rt)).toEqual([{ projectId: "p1" }]));
		const state = (v: "hidden" | "visible") =>
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => v,
			});
		try {
			state("hidden");
			act(() => {
				document.dispatchEvent(new Event("visibilitychange"));
			});
			await waitFor(() => expect(lastHere(rt)).toEqual([]));
			state("visible");
			act(() => {
				document.dispatchEvent(new Event("visibilitychange"));
			});
			await waitFor(() => expect(lastHere(rt)).toEqual([{ projectId: "p1" }]));
		} finally {
			state("visible");
		}
	});
});

describe("who else is here", () => {
	const header = () => screen.findByRole("button", { name: /También aquí/ });

	it("shows the other people of the project, without oneself, one avatar per person", async () => {
		const rt = installRealtime();
		await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("heading", { level: 1, name: "Pulso" });
		// Beto has two tabs (twice in the list); Ana is oneself.
		await fire(rt, presence({ projectId: "p1" }, ["u1", "u2", "u2", "u3"]));
		const group = await header();
		expect(group).toHaveAccessibleName("También aquí: Beto Ruiz, Carla Mora");
		expect(group.querySelectorAll("[data-size]")).toHaveLength(2);
	});

	it("shows nothing when only oneself is here, and drops people who leave", async () => {
		const rt = installRealtime();
		await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("heading", { level: 1 });
		await fire(rt, presence({ projectId: "p1" }, ["u1"]));
		expect(screen.queryByRole("button", { name: /También aquí/ })).toBeNull();
		await fire(rt, presence({ projectId: "p1" }, ["u1", "u2"]));
		await header();
		await fire(rt, presence({ projectId: "p1" }, ["u1"]));
		await waitFor(() =>
			expect(screen.queryByRole("button", { name: /También aquí/ })).toBeNull(),
		);
	});

	it("shows four avatars and +1 with five other people", async () => {
		const rt = installRealtime();
		await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("heading", { level: 1 });
		await fire(
			rt,
			presence({ projectId: "p1" }, ["u1", "u2", "u3", "u4", "u5", "u6"]),
		);
		const group = await header();
		expect(within(group).getByText("+1")).toBeInTheDocument();
		expect(group.querySelectorAll("[data-size]")).toHaveLength(4);
	});

	it("+2 when six other people are here", async () => {
		const rt = installRealtime();
		const extra = makeUser({
			id: "u7",
			name: "Gus Vera",
			email: "g@example.com",
		});
		const db = seed();
		db.users = [...db.users, extra];
		db.members.w1 = [...db.members.w1, makeMember(extra, "member")];
		await renderApp("/w/acme/p/PUL/list", { db });
		await screen.findByRole("heading", { level: 1 });
		await fire(
			rt,
			presence({ projectId: "p1" }, ["u2", "u3", "u4", "u5", "u6", "u7"]),
		);
		const group = await header();
		expect(within(group).getByText("+2")).toBeInTheDocument();
		expect(group.querySelectorAll("[data-size]")).toHaveLength(4);
		expect(group).toHaveAccessibleName(/Gus Vera/);
	});

	it("the full list opens with the keyboard and closes with Escape", async () => {
		const rt = installRealtime();
		const { user } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("heading", { level: 1 });
		await fire(
			rt,
			presence({ projectId: "p1" }, ["u2", "u3", "u4", "u5", "u6"]),
		);
		const group = await header();
		const button = group;
		await user.tab();
		// The tab stops before it: the side navigation (Hitos and Roadmap are the latest) and the project's tabs.
		for (let i = 0; i < 14 && document.activeElement !== button; i++)
			await user.tab();
		expect(button).toHaveFocus();
		await user.keyboard("{Enter}");
		const list = await screen.findByRole("dialog", { name: "Personas aquí" });
		expect(within(list).getByText("Fito Paz")).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(button).toHaveFocus();
	});

	it("a task shows who looks at that task, on the page and in the panel", async () => {
		const rt = installRealtime();
		const { user } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await user.click(await screen.findByRole("link", { name: "Tercera" }));
		const dialog = await screen.findByRole("dialog");
		await within(dialog).findByRole("heading", { level: 2, name: "Tercera" });
		await fire(rt, presence({ taskId: "t3" }, ["u1", "u3"]));
		expect(
			await within(dialog).findByRole("button", {
				name: "También aquí: Carla Mora",
			}),
		).toBeInTheDocument();
		// Another task's presence is not this one's.
		await fire(rt, presence({ taskId: "t1" }, ["u2"]));
		expect(within(dialog).queryByText(/Beto/)).toBeNull();
	});

	it("takes names from the project's people, not from the members list (guests cannot read it)", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("heading", { level: 1 });
		await fire(rt, presence({ projectId: "p1" }, ["u2"]));
		await header();
		expect(db.reads).toContain("/projects/p1/people");
	});

	it("is not announced through the live region and has no accessibility violations", async () => {
		const rt = installRealtime();
		await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("heading", { level: 1 });
		await fire(rt, presence({ projectId: "p1" }, ["u2", "u3"]));
		await header();
		for (const region of document.querySelectorAll(
			'[aria-live], [role="status"], [role="alert"]',
		))
			expect(region.textContent).not.toMatch(/Beto|Carla/);
		await expectNoA11yViolations();
	});

	it("hides the avatars while the connection is down", async () => {
		const rt = installRealtime();
		await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await screen.findByRole("heading", { level: 1 });
		await fire(rt, presence({ projectId: "p1" }, ["u2"]));
		await header();
		act(() => rt.refuse(true));
		act(() => rt.drop());
		await waitFor(() =>
			expect(screen.queryByRole("button", { name: /También aquí/ })).toBeNull(),
		);
	});
});

describe("fix round 1", () => {
	it("keeps who is here when the task goes from the side panel to its own page, without a new here", async () => {
		const rt = installRealtime();
		const { user } = await renderApp("/w/acme/p/PUL/list", { db: seed() });
		await user.click(await screen.findByRole("link", { name: "Tercera" }));
		const dialog = await screen.findByRole("dialog");
		await within(dialog).findByRole("heading", { level: 2, name: "Tercera" });
		await waitFor(() =>
			expect(lastHere(rt)).toEqual([{ projectId: "p1" }, { taskId: "t3" }]),
		);
		await fire(rt, presence({ taskId: "t3" }, ["u3"]));
		await within(dialog).findByRole("button", {
			name: "También aquí: Carla Mora",
		});
		const before = hereMessages(rt).length;
		await user.click(
			within(dialog).getByRole("link", { name: "Abrir página completa" }),
		);
		await screen.findByRole("heading", { level: 1, name: "Tercera" });
		expect(
			await screen.findByRole("button", { name: "También aquí: Carla Mora" }),
		).toBeInTheDocument();
		// Any later render of the page (here: opening and closing a menu) must still find them.
		await user.click(screen.getByRole("button", { name: "Más acciones" }));
		await user.keyboard("{Escape}");
		await new Promise((r) => setTimeout(r, 600));
		expect(
			screen.getByRole("button", { name: "También aquí: Carla Mora" }),
		).toBeInTheDocument();
		expect(hereMessages(rt).length).toBe(before);
	});

	it("asks for the project's people once when somebody new shows up", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/list", { db: seed(2) });
		await screen.findByRole("heading", { level: 1 });
		// Gus joins the project after the page loaded its people.
		const gus = makeUser({
			id: "u9",
			name: "Gus Vera",
			email: "g@example.com",
		});
		db.users.push(gus);
		db.members.w1?.push(makeMember(gus, "member"));
		await fire(rt, presence({ projectId: "p1" }, ["u9"]));
		expect(
			await screen.findByRole("button", { name: "También aquí: Gus Vera" }),
		).toBeInTheDocument();
		const reads = () => db.reads.filter((r) => r === "/projects/p1/people");
		// Somebody the list never has: asked once, not again and again.
		await fire(rt, presence({ projectId: "p1" }, ["u9", "u99"]));
		await new Promise((r) => setTimeout(r, 300));
		const after = reads().length;
		await fire(rt, presence({ projectId: "p1" }, ["u9", "u99", "u9"]));
		await new Promise((r) => setTimeout(r, 300));
		expect(reads().length).toBe(after);
	});

	it("the ring around an avatar in the side panel is the panel's color", () => {
		const css = readFileSync(
			join(import.meta.dirname, "../tasks/TaskPeek.module.css"),
			"utf8",
		);
		expect(css).toMatch(/--presence-ring:\s*var\(--bg-elevated\)/);
	});
});
