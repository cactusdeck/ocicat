import type { LiveEvent, StatusDTO } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { activateLocale } from "../../i18n";
import {
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime, server } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const TODO = "p1-s1";
const DOING = "p1-s2";

const withLimit = (limit: number | null): StatusDTO[] => [
	...makeStatuses("p1").map((s) =>
		s.id === DOING ? { ...s, wipLimit: limit } : s,
	),
	...makeStatuses("p2"),
];
/** Two tasks in "En curso" and two in "Por hacer". */
const seed = (limit: number | null = 2, extraDoing = 0) => ({
	users: [ana, beto],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
	statuses: withLimit(limit),
	tasks: [
		makeTask({ number: 1, statusId: TODO, title: "Alfa" }),
		makeTask({ number: 2, statusId: TODO, title: "Beta" }),
		makeTask({ number: 3, statusId: DOING, title: "Gamma" }),
		makeTask({ number: 4, statusId: DOING, title: "Delta" }),
		...Array.from({ length: extraDoing }, (_, i) =>
			makeTask({ number: 10 + i, statusId: DOING, title: `Extra ${i}` }),
		),
	],
});

type Call = { path: string; body: unknown };
const moves = (db: { calls: Call[] }) =>
	db.calls.filter((c) => /\/tasks\/[^/]+\/move$/.test(c.path));
const head = async (name: string) =>
	screen.findByRole("heading", { level: 2, name: new RegExp(`^${name}`) });
const open = async (
	user: Awaited<ReturnType<typeof renderApp>>["user"],
	ref: string,
) => user.click(await screen.findByRole("button", { name: `Mover ${ref}` }));
const choose = async (
	user: Awaited<ReturnType<typeof renderApp>>["user"],
	item: string,
) => user.click(await screen.findByRole("menuitem", { name: item }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => localStorage.clear());

describe("WIP limit in the column header", () => {
	it("shows n / limit and nothing for a column without a limit", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: seed(2) });
		const doing = await head("En curso");
		expect(within(doing).getByText("2 / 2")).toBeInTheDocument();
		expect(within(doing).queryByText("Límite superado")).toBeNull();
		const todo = await head("Por hacer");
		expect(within(todo).queryByText(/\//)).toBeNull();
	});

	it("says 'Límite superado' in text, with an accessible label, when n is over the limit", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: seed(2, 1) });
		const doing = await head("En curso");
		expect(within(doing).getByText("3 / 2")).toBeInTheDocument();
		expect(within(doing).getByText("Límite superado")).toBeInTheDocument();
		expect(
			within(doing).getByRole("img", {
				name: "3 de 2 tareas: límite superado",
			}),
		).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("counts without the filter: a filter that hides cards does not lower n", async () => {
		await renderApp("/w/acme/p/PUL/board?q=Gamma", { db: seed(2, 1) });
		const doing = await head("En curso");
		// One card matches, but the column holds three of its limit of two.
		expect(within(doing).getByText("3 / 2")).toBeInTheDocument();
		expect(within(doing).getByText("Límite superado")).toBeInTheDocument();
		expect(doing).toHaveTextContent(/^En curso\s*1/);
	});

	it("follows a limit changed by someone else (live)", async () => {
		const rt: FakeRealtime = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/board", { db: seed(5) });
		const doing = await head("En curso");
		expect(within(doing).getByText("2 / 5")).toBeInTheDocument();
		const status = db.statuses.find((s) => s.id === DOING);
		if (status) status.wipLimit = 1;
		const event: LiveEvent = {
			type: "project",
			op: "statuses",
			workspaceId: "w1",
			projectId: "p1",
			actorId: "u2",
			at: Date.now(),
		};
		await act(async () => {
			while (rt.open === 0) await wait(10);
			rt.event(event);
		});
		expect(await screen.findByText("2 / 1")).toBeInTheDocument();
		expect(screen.getByText("Límite superado")).toBeInTheDocument();
	});
});

describe("moving into a full column", () => {
	it("moves, warns with a toast built from the server's warning, and the focus stays on the card's button", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: seed(2),
		});
		await screen.findByText("Gamma");
		await open(user, "PUL-1");
		await choose(user, "En curso · Al principio");
		await waitFor(() =>
			expect(db.tasks.find((t) => t.id === "t1")?.statusId).toBe(DOING),
		);
		expect(
			await screen.findByText("«En curso» pasó su límite: 3 / 2"),
		).toBeInTheDocument();
		const button = await screen.findByRole("button", { name: "Mover PUL-1" });
		await waitFor(() => expect(button).toHaveFocus());
		const doing = await head("En curso");
		expect(within(doing).getByText("Límite superado")).toBeInTheDocument();
	});

	it("does not warn when the move leaves the column at its limit", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/board", {
			db: seed(3),
		});
		await screen.findByText("Gamma");
		await open(user, "PUL-1");
		await choose(user, "En curso · Al principio");
		await waitFor(() => expect(moves(db)).toHaveLength(1));
		await wait(150);
		expect(screen.queryByText(/pasó su límite/)).toBeNull();
	});

	it("does not warn when a card moves inside the same full column", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/board", {
			db: seed(1),
		});
		await screen.findByText("Gamma");
		await open(user, "PUL-4");
		await choose(user, "En curso · Al principio");
		await waitFor(() => expect(moves(db)).toHaveLength(1));
		await wait(150);
		expect(screen.queryByText(/pasó su límite/)).toBeNull();
	});

	it("warns in English with the English interface", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board", { db: seed(2) });
		await screen.findByText("Gamma");
		await act(() => activateLocale("en"));
		await user.click(await screen.findByRole("button", { name: "Move PUL-1" }));
		const items = await screen.findAllByRole("menuitem", {
			name: /^En curso · /,
		});
		await user.click(items[0] as HTMLElement);
		expect(
			await screen.findByText("“En curso” is over its limit: 3 / 2"),
		).toBeInTheDocument();
		await activateLocale("es");
	});
});

describe("the unfiltered counts that feed the badge", () => {
	const unfiltered = (body: {
		filter?: { q?: string; conditions?: unknown[] };
	}) => !body.filter?.q && (body.filter?.conditions ?? []).length === 0;

	it("shows only the plain count, never a false 0 / limit, while they load", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		// Installed after the fake API, so it answers first; the counts are asked a moment later.
		const shown = renderApp("/w/acme/p/PUL/board?q=Gamma", { db: seed(2, 1) });
		await shown;
		server.use(
			http.post("/api/v1/workspaces/:ws/tasks/counts", async ({ request }) => {
				const body = await request.clone().json();
				if (!unfiltered(body as never)) return undefined;
				await gate;
				return undefined;
			}),
		);
		const doing = await head("En curso");
		expect(doing).toHaveTextContent(/^En curso\s*1$/);
		expect(within(doing).queryByText(/\//)).toBeNull();
		release();
		expect(await screen.findByText("3 / 2")).toBeInTheDocument();
	});

	it("falls back to the plain count, with no badge, when they cannot be read", async () => {
		// Installed after the fake API, so it answers first; the counts are asked a moment later.
		const shown = renderApp("/w/acme/p/PUL/board?q=Gamma", { db: seed(2, 1) });
		await shown;
		server.use(
			http.post("/api/v1/workspaces/:ws/tasks/counts", async ({ request }) => {
				const body = await request.clone().json();
				if (!unfiltered(body as never)) return undefined;
				return HttpResponse.json(
					{ error: { code: "internal", message: "boom" } },
					{ status: 500 },
				);
			}),
		);
		const doing = await head("En curso");
		await wait(300);
		expect(doing).toHaveTextContent(/^En curso\s*1$/);
		expect(screen.queryByText(/\d+ \/ \d+/)).toBeNull();
		expect(screen.queryByText("Límite superado")).toBeNull();
	});
});
