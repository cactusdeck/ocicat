import { readFileSync } from "node:fs";
import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeMember, makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { placeDay, windowOf } from "./roadmapModel";
import { asGuest, manyProjectsDb, roadmapDb } from "./roadmapTestKit";

vi.mock("../../api/today", () => ({ todayISO: () => "2026-06-15" }));

const ROUTE = "/w/acme/roadmap";
const LAUNCH = "Épica PUL-1, del 3 al 28 de junio, 40 %, Lanzamiento";
const PLATFORM =
	"Épica PUL-3, del 1 de enero de 2025 al 1 de enero de 2028, 0 %, Plataforma";

beforeEach(() => {
	localStorage.clear();
});

describe("the Roadmap page", () => {
	it("is in the side navigation, for everyone, and opens the page", async () => {
		const { user, path } = await renderApp("/w/acme/tasks", {
			db: roadmapDb(),
		});
		const nav = await screen.findByRole("navigation", { name: "Principal" });
		await user.click(within(nav).getByRole("link", { name: "Roadmap" }));
		expect(path()).toBe(ROUTE);
		expect(
			await screen.findByRole("heading", { level: 1, name: "Roadmap" }),
		).toBeInTheDocument();
	});

	it("draws each dated epic as a link with a spoken name, in a focusable scroll box, and passes axe", async () => {
		await renderApp(ROUTE, { db: roadmapDb() });
		const bar = await screen.findByRole("link", { name: LAUNCH });
		expect(bar).toHaveAttribute("href", "/w/acme/t/PUL-1");
		expect(bar).toHaveAttribute("data-kind", "epic");
		const box = screen.getByRole("region", { name: "Línea de tiempo" });
		expect(box).toHaveAttribute("tabindex", "0");
		expect(box).toContainElement(bar);
		expect(screen.getByRole("button", { name: "Pulso" })).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		await expectNoA11yViolations();
	});

	it("shows twelve months and moves the window with Anterior, Hoy and Siguiente", async () => {
		const { user } = await renderApp(ROUTE, { db: roadmapDb() });
		const scale = await screen.findByRole("list", { name: "Meses" });
		const items = () => within(scale).getAllByRole("listitem");
		expect(items()).toHaveLength(12);
		expect(items()[0]).toHaveTextContent(/may.*2026/i);
		await user.click(screen.getByRole("button", { name: "Siguiente" }));
		expect(items()[0]).toHaveTextContent(/ago.*2026/i);
		await user.click(screen.getByRole("button", { name: "Anterior" }));
		await user.click(screen.getByRole("button", { name: "Anterior" }));
		expect(items()[0]).toHaveTextContent(/feb.*2026/i);
		await user.click(screen.getByRole("button", { name: "Hoy" }));
		expect(items()[0]).toHaveTextContent(/may.*2026/i);
	});

	it("sizes each month column by its days and draws the month lines where the bars count them", async () => {
		await renderApp(ROUTE, { db: roadmapDb() });
		const scale = await screen.findByRole("list", { name: "Meses" });
		const canvas = scale.closest("[data-zoom]") as HTMLElement;
		const win = windowOf("month", "2026-06-15", 0);
		expect(canvas.style.getPropertyValue("--tracks")).toBe(
			win.columns.map((c) => `minmax(0, ${c.days}fr)`).join(" "),
		);
		// Every month line sits at the start of its month, as placeDay counts it.
		const lines = canvas.style.getPropertyValue("--lines");
		for (const c of win.columns.slice(1))
			expect(lines).toContain(`${placeDay(win, c.start).left}%`);
	});

	it("switches to quarters: eight columns, the zoom button pressed, the choice remembered", async () => {
		const { user, view } = await renderApp(ROUTE, { db: roadmapDb() });
		await screen.findByRole("link", { name: LAUNCH });
		const month = screen.getByRole("button", { name: "Mes" });
		const quarter = screen.getByRole("button", { name: "Trimestre" });
		expect(month).toHaveAttribute("aria-pressed", "true");
		await user.click(quarter);
		expect(quarter).toHaveAttribute("aria-pressed", "true");
		expect(month).toHaveAttribute("aria-pressed", "false");
		const scale = screen.getByRole("list", { name: "Trimestres" });
		const items = within(scale).getAllByRole("listitem");
		expect(items).toHaveLength(8);
		expect(items[0]).toHaveTextContent("T1 2026");
		expect(localStorage.getItem("pulso.roadmap.zoom")).toBe("quarter");
		view.unmount();
		await renderApp(ROUTE, { db: roadmapDb() });
		expect(
			await screen.findByRole("list", { name: "Trimestres" }),
		).toBeInTheDocument();
	});

	it("clips an epic that crosses the edge and a three-year one to the window, with arrows", async () => {
		const { user } = await renderApp(ROUTE, { db: roadmapDb() });
		const long = await screen.findByRole("link", { name: PLATFORM });
		expect(long).toHaveAttribute("data-clipped-start", "true");
		expect(long).toHaveAttribute("data-clipped-end", "true");
		expect(long.style.left).toBe("0%");
		expect(long.style.width).toBe("100%");
		expect(within(long).getAllByText(/^[‹›]$/)).toHaveLength(2);
		const inside = screen.getByRole("link", { name: LAUNCH });
		expect(inside).toHaveAttribute("data-clipped-start", "false");
		expect(within(inside).queryByText(/^[‹›]$/)).toBeNull();
		// Moving the window back past the epic's start: the arrow on that side goes away.
		for (let i = 0; i < 6; i++)
			await user.click(screen.getByRole("button", { name: "Anterior" }));
		const moved = await screen.findByRole("link", { name: PLATFORM });
		expect(moved).toHaveAttribute("data-clipped-start", "false");
		expect(moved).toHaveAttribute("data-clipped-end", "true");
	});

	it("keeps a span entirely outside the window reachable, pinned to its edge", async () => {
		const { user } = await renderApp(ROUTE, { db: roadmapDb() });
		await screen.findByRole("link", { name: LAUNCH });
		const next = screen.getByRole("button", { name: "Siguiente" });
		await user.click(next);
		await user.click(next);
		const gone = await screen.findByRole("link", { name: LAUNCH });
		expect(gone).toHaveAttribute("data-edge", "before");
	});

	it("lists epics without dates under 'Sin fechas', not on the timeline, and an epic with one date only too", async () => {
		const db = roadmapDb();
		db.tasks.push({
			...(db.tasks[0] as object),
			id: "t20",
			ref: "PUL-20",
			number: 20,
			title: "Solo fin",
			startDate: null,
			dueDate: "2026-09-01",
		} as never);
		const { user } = await renderApp(ROUTE, { db });
		const heading = await screen.findByRole("heading", { name: "Sin fechas" });
		const list = within(heading.closest("section") as HTMLElement).getByRole(
			"list",
		);
		expect(
			within(list)
				.getAllByRole("link")
				.map((a) => a.textContent),
		).toEqual(
			expect.arrayContaining([
				expect.stringContaining("Sin fechas aún"),
				expect.stringContaining("Solo fin"),
			]),
		);
		const box = screen.getByRole("region", { name: "Línea de tiempo" });
		expect(
			within(box).queryByRole("link", { name: /Sin fechas aún/ }),
		).toBeNull();
		await user.click(
			within(list).getByRole("link", { name: /Sin fechas aún/ }),
		);
		expect(await screen.findByRole("dialog")).toBeInTheDocument();
	});

	it("draws the dated milestones as diamonds with progress; one without a date is only in the table", async () => {
		const { user } = await renderApp(ROUTE, { db: roadmapDb() });
		const diamond = await screen.findByRole("link", {
			name: "Hito Beta, 20 de junio, 25 %",
		});
		expect(diamond).toHaveAttribute("href", "/w/acme/tasks?f=milestone:m1");
		expect(diamond).toHaveAttribute("data-kind", "milestone");
		expect(screen.queryByRole("link", { name: /Sin fecha,/ })).toBeNull();
		await user.click(screen.getByRole("button", { name: "Tabla" }));
		const table = await screen.findByRole("table");
		const row = within(table).getByRole("row", { name: /^Sin fecha Hito/ });
		expect(within(row).getByText("Sin fecha objetivo")).toBeInTheDocument();
	});

	it("switches to an equivalent table, always one button away, and remembers it", async () => {
		const { user, view } = await renderApp(ROUTE, { db: roadmapDb() });
		const toggle = await screen.findByRole("button", { name: "Tabla" });
		expect(toggle).toHaveAttribute("aria-pressed", "false");
		expect(
			screen.getByRole("button", { name: "Línea de tiempo" }),
		).toHaveAttribute("aria-pressed", "true");
		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-pressed", "true");
		const table = await screen.findByRole("table", { name: "Roadmap" });
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((c) => c.textContent),
		).toEqual(["Nombre", "Tipo", "Proyecto", "Inicio", "Fin", "Progreso"]);
		const epic = within(table).getByRole("row", { name: /Lanzamiento/ });
		expect(
			within(epic).getByRole("link", { name: "PUL-1 Lanzamiento" }),
		).toHaveAttribute("href", "/w/acme/t/PUL-1");
		expect(within(epic).getByText("Épica")).toBeInTheDocument();
		expect(within(epic).getByText("Pulso")).toBeInTheDocument();
		expect(within(epic).getByText("40 %")).toBeInTheDocument();
		const beta = within(table).getByRole("row", { name: /Beta/ });
		expect(within(beta).getByText("Hito")).toBeInTheDocument();
		expect(within(beta).getByText("25 %")).toBeInTheDocument();
		const noDates = within(table).getByRole("row", { name: /Sin fechas aún/ });
		expect(within(noDates).getAllByText("—").length).toBeGreaterThanOrEqual(2);
		expect(
			screen.queryByRole("region", { name: "Línea de tiempo" }),
		).toBeNull();
		expect(localStorage.getItem("pulso.roadmap.view")).toBe("table");
		await expectNoA11yViolations();
		view.unmount();
		await renderApp(ROUTE, { db: roadmapDb() });
		expect(await screen.findByRole("table")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Tabla" })).toBeInTheDocument();
	});

	it("folds each of forty projects on its own and keeps every bar a link", async () => {
		const { user } = await renderApp(ROUTE, { db: manyProjectsDb() });
		const heads = await screen.findAllByRole("button", {
			name: /^Proyecto \d\d$/,
		});
		expect(heads).toHaveLength(40);
		expect(
			screen.getAllByRole("link", { name: /^Épica PR\d+-1,/ }),
		).toHaveLength(40);
		const first = heads[0] as HTMLElement;
		await user.click(first);
		expect(first).toHaveAttribute("aria-expanded", "false");
		expect(
			screen.getAllByRole("link", { name: /^Épica PR\d+-1,/ }),
		).toHaveLength(39);
		expect(screen.queryByRole("link", { name: /^Épica PR0-1,/ })).toBeNull();
		await user.click(first);
		expect(
			screen.getAllByRole("link", { name: /^Épica PR\d+-1,/ }),
		).toHaveLength(40);
	});

	it("reaches every bar and diamond with the keyboard, and Enter on an epic opens its panel", async () => {
		const { user, path } = await renderApp(ROUTE, { db: roadmapDb() });
		await screen.findByRole("link", { name: LAUNCH });
		const diamond = screen.getByRole("link", { name: /^Hito Beta/ });
		diamond.focus();
		expect(diamond).toHaveFocus();
		const bar = screen.getByRole("link", { name: LAUNCH });
		bar.focus();
		await user.keyboard("{Enter}");
		await waitFor(() => expect(path()).toContain("peek=PUL-1"));
		expect(await screen.findByRole("dialog")).toBeInTheDocument();
	});

	it("tabs from the scroll box through the milestones row and then the epics, in order", async () => {
		const { user } = await renderApp(ROUTE, { db: roadmapDb() });
		await screen.findByRole("link", { name: LAUNCH });
		const box = screen.getByRole("region", { name: "Línea de tiempo" });
		box.focus();
		await user.tab();
		expect(screen.getByRole("link", { name: /^Hito Beta/ })).toHaveFocus();
		await user.tab();
		expect(screen.getByRole("button", { name: "Pulso" })).toHaveFocus();
		await user.tab();
		expect(screen.getByRole("link", { name: PLATFORM })).toHaveFocus();
		await user.tab();
		expect(screen.getByRole("link", { name: LAUNCH })).toHaveFocus();
	});

	it("shows a guest the epics they can read and no milestones, with no trace of them", async () => {
		const { db } = await renderApp(ROUTE, {
			db: { ...asGuest, ...roadmapDb() },
		});
		expect(
			await screen.findByRole("link", { name: LAUNCH }),
		).toBeInTheDocument();
		expect(screen.queryByText(/hito/i)).toBeNull();
		expect(screen.queryByRole("link", { name: /^Hito/ })).toBeNull();
		expect(db.reads).toContain("/workspaces/w1/roadmap");
		expect(db.reads.some((r) => r.includes("milestones"))).toBe(false);
	});

	it("tells a guest there is nothing yet without naming milestones", async () => {
		await renderApp(ROUTE, { db: { ...asGuest, tasks: [] } });
		expect(
			await screen.findByText("Aún no hay épicas que mostrar."),
		).toBeInTheDocument();
		expect(screen.queryByText(/hito/i)).toBeNull();
	});

	it("says there is nothing yet", async () => {
		await renderApp(ROUTE, { db: { tasks: [], milestones: [] } });
		expect(
			await screen.findByText("Aún no hay épicas ni hitos que mostrar."),
		).toBeInTheDocument();
	});

	it("shows a failed load with a retry", async () => {
		await renderApp(ROUTE, {
			db: {
				...roadmapDb(),
				failures: {
					"GET /workspaces/w1/roadmap": {
						status: 500,
						code: "internal",
						message: "Algo falló",
					},
				},
			},
		});
		expect(
			await screen.findByText("No pudimos cargar el roadmap"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Reintentar" }),
		).toBeInTheDocument();
	});

	it("reads English too", async () => {
		const ana = makeUser({ locale: "en" });
		await renderApp(ROUTE, {
			db: {
				...roadmapDb(),
				users: [ana],
				members: { w1: [makeMember(ana, "admin")] },
			},
			locale: "en",
		});
		expect(
			await screen.findByRole("link", {
				name: "Epic PUL-1, June 3 to 28, 40%, Lanzamiento",
			}),
		).toBeInTheDocument();
	});
});

describe("the Roadmap styles", () => {
	const css = readFileSync(`${import.meta.dirname}/Roadmap.module.css`, "utf8");

	it("scroll inside their own box (the page never scrolls sideways) and keep the lanes at a readable width", () => {
		expect(css).toMatch(/\.scroller\s*{[^}]*overflow-x:\s*auto/);
		expect(css).toMatch(/\.scroller\s*{[^}]*max-width:\s*100%/);
		expect(css).toMatch(/\.canvas\s*{[^}]*min-width:/);
	});

	it("take every color from the theme tokens, so dark mode follows", () => {
		expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(css).not.toMatch(/\brgba?\(/);
		expect(css).not.toMatch(/\bhsla?\(/);
	});
});
