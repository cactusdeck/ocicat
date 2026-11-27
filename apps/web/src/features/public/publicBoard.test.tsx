import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_BOARD_REFRESH_MS } from "../../api/publicLinks";
import { makeLabel, makeTask, makeTheme } from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import {
	type FakePublicLink,
	makePublicToken,
} from "../../testing/publicHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime, server } from "../../testing/server";

/** A live link of project PUL, with a token made for this test only (never printed). */
const linkOf = (over: Partial<FakePublicLink> = {}): FakePublicLink => ({
	id: "pl1",
	projectId: "p1",
	token: makePublicToken(),
	createdAt: 1_700_000_000_000,
	createdBy: "u1",
	revokedAt: null,
	...over,
});

/** Nobody is signed in on the public page: it must work the same for a stranger. */
const anonymous: Partial<FakeDb> = { session: null };

/** Opens the page of `link` and waits for the installation check (outside the shell). */
async function open(
	link: FakePublicLink,
	db: Partial<FakeDb> = {},
	locale?: "en",
) {
	return renderApp(`/public/${link.token}`, {
		db: { ...anonymous, publicLinks: [link], ...db },
		...(locale ? { locale } : {}),
	});
}

const boardRegion = () =>
	screen.findByRole("region", { name: "Columnas del tablero" });
const column = async (name: string) => {
	const heading = await screen.findByRole("heading", { level: 2, name });
	const section = heading.closest("section");
	if (!section) throw new Error(`no column ${name}`);
	return section;
};
const boardReads = (db: FakeDb) =>
	db.reads.filter((r) => r === "/public/boards/[token]").length;

/** Every path the page asked for, kept while a test runs (compared as booleans: one of them holds the token). */
let seen: string[] = [];
const onStart = ({ request }: { request: Request }) =>
	seen.push(new URL(request.url).pathname);
beforeEach(() => {
	seen = [];
	server.events.on("request:start", onStart);
});
afterEach(() => {
	server.events.removeListener("request:start", onStart);
	vi.useRealTimers();
	vi.restoreAllMocks();
	Object.defineProperty(document, "visibilityState", {
		value: "visible",
		configurable: true,
	});
});

const tasks = [
	makeTask({
		number: 1,
		title: "Diseñar la portada",
		priority: "high",
		labelIds: ["l1"],
		dueDate: "2020-01-15",
		subtasks: { total: 3, done: 1 },
	}),
	makeTask({
		number: 2,
		title: "Corregir el menú",
		type: "bug",
		statusId: "p1-s2",
	}),
];

describe("the public board", () => {
	it("draws the columns in order and the cards with what anyone may see, in the installation's colors", async () => {
		const realtime = installRealtime();
		const errors = vi.spyOn(console, "error");
		const warnings = vi.spyOn(console, "warn");
		const link = linkOf();
		await open(link, {
			tasks,
			labels: [makeLabel({ id: "l1", name: "Portada", color: "violet" })],
			// The project's space has its own accent: the public page keeps the installation's.
			workspaceThemes: {
				w1: makeTheme({ workspaceId: "w1", accent: "#d43f8d" }),
			},
		});
		expect(
			await screen.findByRole("heading", { level: 1, name: "Pulso" }),
		).toBeInTheDocument();
		expect(screen.getByText("PUL")).toBeInTheDocument();
		const region = await boardRegion();
		const names = within(region)
			.getAllByRole("heading", { level: 2 })
			.map((h) => h.textContent);
		expect(names.map((n) => n?.replace(/\d+$/, "").trim())).toEqual([
			"Por hacer",
			"En curso",
			"En revisión",
			"Hecho",
			"Cancelado",
		]);
		const todo = await column("Por hacer 1");
		expect(todo.getAttribute("style")).toContain("var(--color-gray)");
		const card = within(todo).getByText("Diseñar la portada").closest("li");
		if (!card) throw new Error("no card");
		expect(within(card).getByText("PUL-1")).toBeInTheDocument();
		expect(
			within(card).getByRole("img", { name: "Prioridad: Alta" }),
		).toBeInTheDocument();
		expect(within(card).getByText("Portada")).toBeInTheDocument();
		expect(within(card).getByText("Sub-tareas: 1 de 3")).toBeInTheDocument();
		expect(within(card).getByText(/Vencida/)).toBeInTheDocument();
		const doing = await column("En curso 1");
		expect(doing.getAttribute("style")).toContain("var(--color-amber)");
		expect(within(doing).getByRole("img", { name: /Bug/ })).toBeInTheDocument();
		// Nothing of the workspace's theme, the shell, a module or the live channel.
		expect(document.getElementById("pulso-workspace-theme")).toBeNull();
		expect(seen.some((p) => /\/workspaces\//.test(p))).toBe(false);
		expect(seen.some((p) => p.startsWith("/ext/"))).toBe(false);
		expect(seen.some((p) => p.includes("/ext/"))).toBe(false);
		expect(seen.some((p) => p.endsWith("/auth/me"))).toBe(false);
		expect(seen.some((p) => p.endsWith("/realtime"))).toBe(false);
		expect(realtime.connections).toBe(0);
		expect(errors).not.toHaveBeenCalled();
		expect(warnings).not.toHaveBeenCalled();
		await expectNoA11yViolations();
	});

	it("asks for the board without cookies, and keeps the token out of the title, storage and console", async () => {
		const log = vi.spyOn(console, "log");
		const sent = vi.spyOn(globalThis, "fetch");
		const link = linkOf();
		await open(link, { session: "u1", tasks });
		await boardRegion();
		const boardCalls = sent.mock.calls.filter(([input]) =>
			String(input instanceof Request ? input.url : input).includes(
				"/public/boards/",
			),
		);
		expect(boardCalls.map(([, init]) => init?.credentials)).toEqual(["omit"]);
		// The project's name and the installation's, never the token.
		expect(document.title).toMatch(/^Pulso · /);
		expect(document.title.includes(link.token)).toBe(false);
		const stored = Object.keys(localStorage).map(
			(k) => `${k}=${localStorage.getItem(k)}`,
		);
		expect(stored.some((s) => s.includes(link.token))).toBe(false);
		expect(
			log.mock.calls.some((c) => JSON.stringify(c).includes(link.token)),
		).toBe(false);
		// Signed in or not, the page is the same: nothing about the person is asked for.
		expect(seen.some((p) => p.endsWith("/auth/me"))).toBe(false);
	});

	it("tells search engines and other sites nothing: noindex and no referrer while it is open", async () => {
		const link = linkOf();
		const { go } = await open(link, { tasks });
		await boardRegion();
		expect(
			document.head
				.querySelector('meta[name="robots"]')
				?.getAttribute("content"),
		).toContain("noindex");
		expect(
			document.head
				.querySelector('meta[name="referrer"]')
				?.getAttribute("content"),
		).toBe("no-referrer");
		await go("/login");
		await waitFor(() =>
			expect(document.head.querySelector('meta[name="robots"]')).toBeNull(),
		);
		expect(document.head.querySelector('meta[name="referrer"]')).toBeNull();
	});

	it("is read-only: nothing on the board can be pressed, opened or edited", async () => {
		const link = linkOf();
		await open(link, { tasks });
		const region = await boardRegion();
		const main = screen.getByRole("main");
		const focusable = main.querySelectorAll(
			'a[href], button, input, select, textarea, [contenteditable], [tabindex]:not([tabindex="-1"])',
		);
		// Only the board itself, so a keyboard can scroll it sideways.
		expect([...focusable]).toEqual([region]);
		expect(within(main).queryAllByRole("link")).toEqual([]);
		expect(within(main).queryAllByRole("button")).toEqual([]);
	});

	it("says «y N más» under a column that holds more than it shows", async () => {
		const many = Array.from({ length: 205 }, (_, i) =>
			makeTask({ number: i + 1, title: `Tarea ${i + 1}` }),
		);
		const link = linkOf();
		await open(link, { tasks: many });
		const todo = await column("Por hacer 205");
		expect(within(todo).getAllByRole("listitem")).toHaveLength(200);
		expect(within(todo).getByText("y 5 más")).toBeInTheDocument();
		const done = await column("Hecho 0");
		expect(within(done).getByText("Sin tareas")).toBeInTheDocument();
		expect(within(done).queryByText(/más$/)).not.toBeInTheDocument();
	});

	it("speaks English", async () => {
		const link = linkOf();
		await open(link, { tasks }, "en");
		expect(
			await screen.findByRole("region", { name: "Board columns" }),
		).toBeInTheDocument();
		expect(screen.getByText(/Read-only/)).toBeInTheDocument();
		await expectNoA11yViolations();
	});
});

describe("a link that opens nothing", () => {
	const NOT_FOUND = "Este enlace no existe o ya no está activo";

	it.each([
		["an invented token", () => ({ link: linkOf(), stored: [] })],
		[
			"a turned off link",
			() => {
				const link = linkOf({ revokedAt: 1_700_000_100_000 });
				return { link, stored: [link] };
			},
		],
		[
			"an archived project",
			() => {
				const link = linkOf({ projectId: "p3" });
				return { link, stored: [link] };
			},
		],
		[
			"a malformed token",
			() => ({ link: { ...linkOf(), token: "abc" }, stored: [] }),
		],
	])("says the same for %s, with no hint", async (_, make) => {
		const { link, stored } = make();
		await renderApp(`/public/${link.token}`, {
			db: { ...anonymous, publicLinks: stored, tasks },
		});
		expect(
			await screen.findByRole("heading", { level: 1, name: NOT_FOUND }),
		).toBeInTheDocument();
		expect(screen.queryByText("Pulso")).not.toBeInTheDocument();
		expect(screen.queryByText("Archivo viejo")).not.toBeInTheDocument();
		expect(within(screen.getByRole("main")).queryByRole("button")).toBeNull();
		await expectNoA11yViolations();
	});

	it("is not asked for again when the connection comes back", async () => {
		const link = linkOf();
		const { db } = await renderApp(`/public/${link.token}`, {
			db: { ...anonymous, publicLinks: [], tasks },
		});
		expect(
			await screen.findByRole("heading", { level: 1, name: NOT_FOUND }),
		).toBeInTheDocument();
		const before = boardReads(db);
		act(() => {
			onlineManager.setOnline(false);
			onlineManager.setOnline(true);
		});
		await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
		expect(boardReads(db)).toBe(before);
	});

	it("a link turned off while the page is open stops showing the board at the next refresh", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const link = linkOf();
		await open(link, { tasks });
		await boardRegion();
		link.revokedAt = Date.now();
		await act(async () => {
			vi.advanceTimersByTime(PUBLIC_BOARD_REFRESH_MS);
		});
		expect(
			await screen.findByRole("heading", { level: 1, name: NOT_FOUND }),
		).toBeInTheDocument();
		expect(screen.queryByText("Diseñar la portada")).not.toBeInTheDocument();
	});
});

describe("refreshing", () => {
	it("asks again every minute while the page is visible, and not while it is hidden", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const link = linkOf();
		const { db } = await open(link, { tasks });
		await boardRegion();
		expect(PUBLIC_BOARD_REFRESH_MS).toBe(60_000);
		expect(boardReads(db)).toBe(1);

		await act(async () => {
			vi.advanceTimersByTime(59_000);
		});
		expect(boardReads(db)).toBe(1);
		await act(async () => {
			vi.advanceTimersByTime(1_000);
		});
		await waitFor(() => expect(boardReads(db)).toBe(2));

		db.tasks.push(makeTask({ number: 3, title: "Nueva tarea" }));
		await act(async () => {
			vi.advanceTimersByTime(PUBLIC_BOARD_REFRESH_MS);
		});
		expect(await screen.findByText("Nueva tarea")).toBeInTheDocument();
		const before = boardReads(db);

		await act(async () => {
			Object.defineProperty(document, "visibilityState", {
				value: "hidden",
				configurable: true,
			});
			document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
		});
		await act(async () => {
			vi.advanceTimersByTime(3 * PUBLIC_BOARD_REFRESH_MS);
		});
		expect(boardReads(db)).toBe(before);

		// Back on screen: it catches up at once.
		await act(async () => {
			Object.defineProperty(document, "visibilityState", {
				value: "visible",
				configurable: true,
			});
			document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
		});
		await waitFor(() => expect(boardReads(db)).toBe(before + 1));
	});

	it("a refusal for too many visits keeps the board, says so quietly and tries again at the next minute", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const link = linkOf();
		const { db } = await open(link, { tasks });
		await boardRegion();
		db.failures["GET /public/boards"] = {
			status: 429,
			code: "rate_limited",
			message: "Demasiados intentos. Vuelve a intentarlo en unos minutos.",
			details: { retryAfterSeconds: 900 },
		};
		await act(async () => {
			vi.advanceTimersByTime(PUBLIC_BOARD_REFRESH_MS);
		});
		expect(
			await screen.findByText(/hubo demasiadas visitas desde tu conexión/),
		).toBeInTheDocument();
		expect(screen.getByText("Diseñar la portada")).toBeInTheDocument();

		delete db.failures["GET /public/boards"];
		const before = boardReads(db);
		await act(async () => {
			vi.advanceTimersByTime(PUBLIC_BOARD_REFRESH_MS);
		});
		await waitFor(() => expect(boardReads(db)).toBe(before + 1));
		await waitFor(() =>
			expect(
				screen.queryByText(/hubo demasiadas visitas desde tu conexión/),
			).not.toBeInTheDocument(),
		);
	});

	it("a refusal before anything loaded says so, with a retry", async () => {
		const link = linkOf();
		const { user, db } = await open(link, {
			tasks,
			failures: {
				"GET /public/boards": {
					status: 429,
					code: "rate_limited",
					message: "Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					details: { retryAfterSeconds: 900 },
				},
			},
		});
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "Demasiadas visitas desde tu conexión",
			}),
		).toBeInTheDocument();
		await expectNoA11yViolations();
		delete db.failures["GET /public/boards"];
		await user.click(screen.getByRole("button", { name: "Reintentar" }));
		expect(await boardRegion()).toBeInTheDocument();
	});

	it("a server that is shutting down or unreachable: a plain error with a retry, and the board kept once loaded", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const link = linkOf();
		const { db } = await open(link, { tasks });
		await boardRegion();
		db.failures["GET /public/boards"] = {
			status: 503,
			code: "unavailable",
			message: "Pulso se está cerrando",
		};
		await act(async () => {
			vi.advanceTimersByTime(PUBLIC_BOARD_REFRESH_MS);
		});
		// Retried twice like any 5xx, then the quiet notice over the last board.
		await act(async () => {
			vi.advanceTimersByTime(10_000);
		});
		expect(
			await screen.findByText(/No pudimos actualizar el tablero/),
		).toBeInTheDocument();
		expect(screen.getByText("Diseñar la portada")).toBeInTheDocument();
	});

	it("a server that cannot answer on the first visit: an error with a retry", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const link = linkOf();
		await open(link, {
			tasks,
			failures: {
				"GET /public/boards": {
					status: 503,
					code: "unavailable",
					message: "Pulso se está cerrando",
				},
			},
		});
		await act(async () => {
			vi.advanceTimersByTime(10_000);
		});
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "No pudimos cargar el tablero",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Reintentar" }),
		).toBeInTheDocument();
	});
});
