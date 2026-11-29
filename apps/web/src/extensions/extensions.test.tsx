import type {
	InstanceDTO,
	LiveEvent,
	ViewConfig,
} from "@cactusdeck/pulso-shared";
import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../i18n";
import { invalidateFor } from "../realtime/invalidate";
import { makeInstance, makeTask, makeUser } from "../testing/fixtures";
import type { FakeDb } from "../testing/handlers";
import { makeFakeTaskLink } from "../testing/integrationHandlers";
import { renderApp } from "../testing/render";
import { installRealtime } from "../testing/server";
import type { FakeView } from "../testing/viewHandlers";
import { loadExtension, setChunkImporterForTests } from "./loader";
import {
	activeExtension,
	extensionState,
	settleExtension,
	type WebHost,
	type WebParts,
} from "./registry";

const CHUNK = "/ext/sample/0123456789ab/main.js";
const withExtension = (web: string | null = CHUNK): InstanceDTO =>
	makeInstance({ extension: { id: "sample", version: "1.0.0", web } });

/** The neutral module of these tests, as a chunk's `register` would build it. */
function sampleModule(over: Partial<WebParts> = {}) {
	const invalidate = vi.fn();
	const hosts: WebHost[] = [];
	const register = vi.fn(async (host: WebHost): Promise<WebParts> => {
		hosts.push(host);
		return {
			routes: [{ path: "hello", element: <p>Ruta del módulo</p> }],
			adminTabs: [
				{
					path: "audit",
					label: () => host.t("ext.sample.audit"),
					element: <p>Registro del módulo</p>,
				},
			],
			settingsTabs: [
				{
					path: "rules",
					label: () => host.t("ext.sample.rules"),
					element: <p>Reglas del módulo</p>,
				},
			],
			projectTabs: [
				{
					path: "reports",
					label: () => host.t("ext.sample.reports"),
					element: <p>Informes del módulo</p>,
				},
			],
			layouts: [
				{
					name: "table",
					label: () => host.t("ext.sample.table"),
					element: ({ projectKey }) => <p>Tabla de {projectKey}</p>,
				},
			],
			taskSections: [
				{
					id: "notes",
					element: ({ taskId, projectId }) => (
						<section aria-label="Notas del módulo">
							Notas de {taskId} en {projectId}
						</section>
					),
				},
			],
			messages: {
				es: {
					"ext.sample.audit": "Registro",
					"ext.sample.rules": "Reglas",
					"ext.sample.reports": "Informes",
					"ext.sample.table": "Tabla",
					"ext.sample.hello": "Hola, {name}",
					"ext.sample.app": "Con {app}",
				},
				en: {
					"ext.sample.audit": "Log",
					"ext.sample.rules": "Rules",
					"ext.sample.reports": "Reports",
					"ext.sample.table": "Table",
					"ext.sample.hello": "Hello, {name}",
					"ext.sample.onlyEnglish": "Only in English",
				},
			},
			invalidate,
			...over,
		};
	});
	const importer = vi.fn(async (_url: string) => ({ default: register }));
	setChunkImporterForTests(importer);
	return { importer, register, invalidate, hosts };
}

afterEach(() => {
	setChunkImporterForTests(null);
	vi.restoreAllMocks();
});

const admin = makeUser({ isInstanceAdmin: true });

describe("without an extension", () => {
	it("no slot paints anything and nothing of /ext/ is asked for", async () => {
		const { importer } = sampleModule();
		const { db } = await renderApp("/admin/people", {
			db: { users: [admin, makeUser({ id: "u2", name: "Beto Ruiz" })] },
		});
		const nav = await screen.findByRole("navigation", {
			name: "Secciones de administración",
		});
		expect(within(nav).getAllByRole("link")).toHaveLength(5);
		expect(importer).not.toHaveBeenCalled();
		expect(db.reads.some((r) => r.startsWith("/ext/"))).toBe(false);
		expect(activeExtension()).toBeNull();
	});

	it("an extension without a web chunk loads nothing either", async () => {
		const { importer } = sampleModule();
		await renderApp("/w/acme/p/PUL/board", {
			db: { instance: withExtension(null) },
		});
		await screen.findByRole("navigation", { name: "Secciones del proyecto" });
		expect(importer).not.toHaveBeenCalled();
	});
});

describe("with an extension's chunk", () => {
	it("imports it once, with the host's libraries, and its admin tab and route paint", async () => {
		const { importer, register, hosts } = sampleModule();
		const { user, go, path } = await renderApp("/admin/people", {
			db: {
				instance: withExtension(),
				users: [admin, makeUser({ id: "u2", name: "Beto Ruiz" })],
			},
		});
		const nav = await screen.findByRole("navigation", {
			name: "Secciones de administración",
		});
		await within(nav).findByRole("link", { name: "Registro" });
		// The license's own tab comes before the module's.
		expect(
			within(nav)
				.getAllByRole("link")
				.map((l) => l.textContent)
				.slice(-2),
		).toEqual(["Licencia", "Registro"]);
		await user.click(within(nav).getByRole("link", { name: "Registro" }));
		expect(await screen.findByText("Registro del módulo")).toBeInTheDocument();
		expect(path()).toBe("/admin/ext/sample/audit");
		go("/w/acme/ext/sample/hello");
		expect(await screen.findByText("Ruta del módulo")).toBeInTheDocument();
		go("/admin/people");
		await screen.findByText("Beto Ruiz");
		expect(importer).toHaveBeenCalledTimes(1);
		expect(importer).toHaveBeenCalledWith(CHUNK);
		expect(register).toHaveBeenCalledTimes(1);
		const host = hosts[0];
		expect(host?.apiVersion).toBe(1);
		expect(typeof host?.lib.React.useState).toBe("function");
		expect(typeof host?.lib.jsxRuntime.jsx).toBe("function");
		expect(typeof host?.lib.router.useParams).toBe("function");
		expect(typeof host?.lib.query.useQuery).toBe("function");
		expect(typeof host?.ui.Button).toBe("object");
		expect(typeof host?.useInstance).toBe("function");
	});

	it("an unknown path of the module, or another extension's id, is the not-found page", async () => {
		sampleModule();
		const { go } = await renderApp("/w/acme/ext/sample/nope", {
			db: { instance: withExtension() },
		});
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
		go("/w/acme/ext/other/hello");
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
		go("/w/acme/ext/sample/hello");
		expect(await screen.findByText("Ruta del módulo")).toBeInTheDocument();
	});

	it("its settings and project tabs appear and their routes paint", async () => {
		sampleModule();
		const { user, path, go } = await renderApp("/w/acme/settings/members", {
			db: { instance: withExtension() },
		});
		const settings = await screen.findByRole("navigation", {
			name: "Secciones de ajustes",
		});
		await user.click(
			await within(settings).findByRole("link", { name: "Reglas" }),
		);
		expect(await screen.findByText("Reglas del módulo")).toBeInTheDocument();
		expect(path()).toBe("/w/acme/settings/ext/sample/rules");
		go("/w/acme/p/PUL/board");
		const project = await screen.findByRole("navigation", {
			name: "Secciones del proyecto",
		});
		await user.click(
			await within(project).findByRole("link", { name: "Informes" }),
		);
		expect(await screen.findByText("Informes del módulo")).toBeInTheDocument();
		expect(path()).toBe("/w/acme/p/PUL/ext/sample/reports");
	});

	it("TaskDetail paints the module's section right after Desarrollo", async () => {
		sampleModule();
		await renderApp("/w/acme/t/PUL-1", {
			db: {
				instance: withExtension(),
				tasks: [makeTask({ number: 1 })],
				taskLinks: [makeFakeTaskLink()],
			},
		});
		const notes = await screen.findByRole("region", {
			name: "Notas del módulo",
		});
		expect(notes).toHaveTextContent("Notas de t1 en p1");
		const dev = (
			await screen.findByRole("heading", { level: 2, name: "Desarrollo" })
		).closest("section");
		if (!dev) throw new Error("no Desarrollo section");
		expect(
			dev.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		const next = dev.nextElementSibling;
		expect(next === notes || next?.contains(notes)).toBe(true);
	});

	it("a layout `ext:sample.table` is a choice among the project's layouts and its page paints it", async () => {
		sampleModule();
		const { user, path } = await renderApp("/w/acme/p/PUL/board", {
			db: { instance: withExtension() },
		});
		const project = await screen.findByRole("navigation", {
			name: "Secciones del proyecto",
		});
		await user.click(
			await within(project).findByRole("link", { name: "Tabla" }),
		);
		expect(await screen.findByText("Tabla de PUL")).toBeInTheDocument();
		expect(path()).toBe("/w/acme/p/PUL/view/ext:sample.table");
	});

	it("the project's address opens that layout when it was the last one used, once the chunk is there", async () => {
		sampleModule();
		const first = await renderApp("/w/acme/p/PUL/view/ext:sample.table", {
			db: { instance: withExtension() },
		});
		await screen.findByText("Tabla de PUL");
		expect(localStorage.getItem("pulso.layout.p1")).toBe("ext:sample.table");
		first.go("/w/acme/p/PUL?f=priority:high");
		await waitFor(() =>
			expect(first.path()).toBe(
				"/w/acme/p/PUL/view/ext:sample.table?f=priority:high",
			),
		);
	});

	it("a saved view with that layout opens on its page", async () => {
		sampleModule();
		const { path } = await renderApp("/w/acme/p/PUL/board", {
			db: { instance: withExtension(), views: [tableView()] },
		});
		const link = await screen.findByRole("link", { name: "Mesa" });
		expect(link.getAttribute("href")).toBe(
			"/w/acme/p/PUL/view/ext:sample.table?view=v1",
		);
		link.click();
		expect(await screen.findByText("Tabla de PUL")).toBeInTheDocument();
		expect(path()).toBe("/w/acme/p/PUL/view/ext:sample.table?view=v1");
	});

	it("`invalidateFor` with the module's live event calls its invalidator, also from the live channel", async () => {
		const { invalidate } = sampleModule();
		const realtime = installRealtime();
		await renderApp("/w/acme/ext/sample/hello", {
			db: { instance: withExtension() },
		});
		await screen.findByText("Ruta del módulo");
		const qc = new QueryClient();
		invalidateFor(qc, {
			type: "ext",
			ext: "sample",
			name: "notes",
			workspaceId: "w1",
			ids: ["n1", "n2"],
			at: 1,
		});
		expect(invalidate).toHaveBeenCalledWith(qc, {
			name: "notes",
			ids: ["n1", "n2"],
		});
		// Another extension's event is not this module's.
		invalidateFor(qc, {
			type: "ext",
			ext: "other",
			name: "notes",
			workspaceId: "w1",
			ids: [],
			at: 1,
		});
		expect(invalidate).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(realtime.open).toBe(1));
		act(() =>
			realtime.event({
				type: "ext",
				ext: "sample",
				name: "rules",
				workspaceId: "w1",
				projectId: "p1",
				ids: ["r1"],
				at: 2,
			}),
		);
		await waitFor(() =>
			expect(invalidate).toHaveBeenLastCalledWith(expect.anything(), {
				name: "rules",
				ids: ["r1"],
			}),
		);
	});

	it("`t` reads the module's words in the active language and falls back to the other one", async () => {
		const { hosts } = sampleModule();
		await renderApp("/w/acme/ext/sample/hello", {
			db: { instance: withExtension() },
		});
		await screen.findByText("Ruta del módulo");
		const host = hosts[0];
		if (!host) throw new Error("not registered");
		expect(host.t("ext.sample.hello", { name: "Ana" })).toBe("Hola, Ana");
		expect(host.t("ext.sample.onlyEnglish")).toBe("Only in English");
		expect(host.t("ext.sample.app")).toBe("Con Pulso");
		expect(host.t("ext.sample.missing")).toBe("ext.sample.missing");
		await act(() => activateLocale("en"));
		expect(host.t("ext.sample.hello", { name: "Ana" })).toBe("Hello, Ana");
		expect(host.t("ext.sample.app")).toBe("Con Pulso");
	});

	it("words outside `ext.<id>.` and pieces that are not well formed are left out, with a warning", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { hosts } = sampleModule({
			adminTabs: [
				{ path: "../up", label: () => "Arriba", element: <p>x</p> },
				{
					path: "fine",
					label: "Fijo" as unknown as () => string,
					element: <p>y</p>,
				},
			],
			messages: {
				es: { "views.save": "Pisado", "ext.other.x": "Otro" },
				en: {},
			},
		});
		const { go } = await renderApp("/w/acme/ext/sample/hello", {
			db: { instance: withExtension() },
		});
		await screen.findByText("Ruta del módulo");
		expect(hosts[0]?.t("ext.other.x")).toBe("ext.other.x");
		go("/w/acme/p/PUL/board");
		// Pulso's own words stay its own.
		expect(await screen.findByRole("link", { name: "Lista" })).toBeTruthy();
		expect(warn).toHaveBeenCalled();
		expect(activeExtension()?.parts.adminTabs ?? []).toHaveLength(0);
	});
});

describe("a module that fails", () => {
	it("a chunk that does not load leaves the whole app, no slots and a warning in the console", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		setChunkImporterForTests(async () => {
			throw new TypeError("Failed to fetch dynamically imported module");
		});
		const { go } = await renderApp("/w/acme/p/PUL/board", {
			db: { instance: withExtension(), views: [tableView()] },
		});
		const project = await screen.findByRole("navigation", {
			name: "Secciones del proyecto",
		});
		await waitFor(() => expect(warn).toHaveBeenCalled());
		expect(within(project).queryByRole("link", { name: "Tabla" })).toBeNull();
		// Community's own: Tablero, Lista, Backlog, Cronograma, Calendario and Ajustes.
		expect(within(project).getAllByRole("link")).toHaveLength(6);
		go("/w/acme/ext/sample/hello");
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
		expect(activeExtension()).toBeNull();
	});

	it("`register` that throws, or answers garbage, leaves no slots and nothing on screen", async () => {
		for (const register of [
			async () => {
				throw new Error("módulo roto");
			},
			async () => "basura",
			async () => null,
		]) {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			setChunkImporterForTests(async () => ({ default: register }));
			const { view } = await renderApp("/w/acme/p/PUL/board", {
				db: { instance: withExtension() },
			});
			const project = await screen.findByRole("navigation", {
				name: "Secciones del proyecto",
			});
			await waitFor(() => expect(warn).toHaveBeenCalled());
			// Community's own: Tablero, Lista, Backlog, Cronograma, Calendario and Ajustes.
			expect(within(project).getAllByRole("link")).toHaveLength(6);
			expect(screen.queryByText(/módulo roto|basura/)).toBeNull();
			expect(activeExtension()).toBeNull();
			view.unmount();
			const { resetExtensionsForTests } = await import("./registry");
			resetExtensionsForTests();
			warn.mockRestore();
		}
	});

	it("a module element that throws while painting takes only its own slot down", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		sampleModule({
			taskSections: [
				{
					id: "boom",
					element: () => {
						throw new Error("sección rota");
					},
				},
			],
		});
		await renderApp("/w/acme/t/PUL-1", {
			db: { instance: withExtension(), tasks: [makeTask({ number: 1 })] },
		});
		expect(
			await screen.findByRole("heading", { level: 1, name: "Tarea 1" }),
		).toBeInTheDocument();
		await waitFor(() => expect(warn).toHaveBeenCalled());
		expect(screen.queryByText(/sección rota/)).toBeNull();
	});
});

describe("a module that fails (round 1)", () => {
	it("a chunk that never answers, or a `register` that never does, gives up at 10 s: no slots", async () => {
		vi.useFakeTimers();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			for (const importer of [
				() => new Promise<unknown>(() => {}),
				async () => ({ default: () => new Promise(() => {}) }),
			]) {
				const { resetExtensionsForTests } = await import("./registry");
				resetExtensionsForTests();
				setChunkImporterForTests(importer);
				const done = loadExtension({ id: "sample", web: CHUNK });
				await vi.advanceTimersByTimeAsync(9_999);
				expect(extensionState().settled).toBe(false);
				await vi.advanceTimersByTimeAsync(1);
				await done;
				expect(extensionState()).toEqual({ settled: true, active: null });
			}
			expect(warn).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("a piece that failed tries again on another project", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		sampleModule({
			layouts: [
				{
					name: "table",
					label: () => "Tabla",
					element: ({ projectKey }) => {
						if (projectKey === "PUL") throw new Error("vista rota");
						return <p>Tabla de {projectKey}</p>;
					},
				},
			],
		});
		// Both projects already loaded: going back to one keeps the page mounted.
		const { go } = await renderApp("/w/acme/p/OPS/view/ext:sample.table", {
			db: { instance: withExtension() },
		});
		expect(await screen.findByText("Tabla de OPS")).toBeInTheDocument();
		go("/w/acme/p/PUL/view/ext:sample.table");
		await waitFor(() => expect(warn).toHaveBeenCalled());
		await waitFor(() => expect(screen.queryByText("Tabla de OPS")).toBeNull());
		go("/w/acme/p/OPS/view/ext:sample.table");
		expect(await screen.findByText("Tabla de OPS")).toBeInTheDocument();
	});

	it("an `invalidate` that throws or rejects is a warning, never an unhandled rejection", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);
		try {
			const event: LiveEvent = {
				type: "ext",
				ext: "sample",
				name: "notes",
				workspaceId: "w1",
				ids: ["n1"],
				at: 1,
			};
			settleExtension({
				id: "sample",
				parts: {
					invalidate: () => {
						throw new Error("roto");
					},
				},
			});
			expect(() => invalidateFor(new QueryClient(), event)).not.toThrow();
			settleExtension({
				id: "sample",
				parts: {
					invalidate: (async () => {
						throw new Error("roto");
					}) as unknown as WebParts["invalidate"],
				},
			});
			invalidateFor(new QueryClient(), event);
			await new Promise((r) => setTimeout(r, 20));
			expect(unhandled).not.toHaveBeenCalled();
			expect(warn).toHaveBeenCalledTimes(2);
		} finally {
			process.off("unhandledRejection", unhandled);
		}
	});
});

describe("a saved view of an extension's layout without the extension", () => {
	it("opens the list, and the project's layouts do not offer it", async () => {
		const { path } = await renderApp("/w/acme/p/PUL/board", {
			db: { views: [tableView()], tasks: [makeTask({ number: 1 })] },
		});
		const link = await screen.findByRole("link", { name: "Mesa" });
		expect(link.getAttribute("href")).toBe("/w/acme/p/PUL/list?view=v1");
		const project = screen.getByRole("navigation", {
			name: "Secciones del proyecto",
		});
		expect(within(project).queryByRole("link", { name: "Tabla" })).toBeNull();
		link.click();
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/list?view=v1"));
		expect(
			await screen.findByRole("button", { name: "Mesa" }),
		).toBeInTheDocument();
		// Opening it as a list is not a change of the view.
		expect(screen.queryByText("Cambios sin guardar")).toBeNull();
	});

	it("the project's address opens the board when the last layout was that one", async () => {
		localStorage.setItem("pulso.layout.p1", "ext:sample.table");
		const { path } = await renderApp("/w/acme/p/PUL", {});
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/board"));
	});

	it("its page sends to the list, with the address's view", async () => {
		const { path } = await renderApp(
			"/w/acme/p/PUL/view/ext:sample.table?view=v1",
			{ db: { views: [tableView()], tasks: [makeTask({ number: 1 })] } },
		);
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/list?view=v1"));
		expect(
			await screen.findByRole("button", { name: "Mesa" }),
		).toBeInTheDocument();
	});
});

describe("the reload notice", () => {
	const instanceAs = (db: FakeDb, instance: InstanceDTO) => {
		db.instance = instance;
	};

	const NOTICE = "La aplicación cambió en el servidor";
	const themeEvent = (version: number) =>
		({ type: "theme", workspaceId: "w1", version, at: version }) as const;

	it("appears, persistent and with a reload button, when /instance asked again names another extension", async () => {
		const reads = (db: FakeDb) =>
			db.reads.filter((r) => r === "/instance").length;
		const realtime = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/board", {});
		await screen.findByRole("navigation", { name: "Secciones del proyecto" });
		await waitFor(() => expect(realtime.open).toBe(1));
		const before = reads(db);
		instanceAs(db, withExtension());
		// A live `theme` asks for /instance again (an activation announces none yet).
		act(() => realtime.event(themeEvent(1)));
		await waitFor(() => expect(reads(db)).toBeGreaterThan(before));
		const notice = await screen.findByText(NOTICE);
		const toast = notice.closest("li");
		if (!toast) throw new Error("no toast");
		expect(
			within(toast).getByRole("button", { name: "Recargar" }),
		).toBeInTheDocument();
		// Nothing of the new extension is loaded: that is what reloading is for.
		expect(activeExtension()).toBeNull();
		// Once, however many times it is asked again.
		act(() => realtime.event(themeEvent(2)));
		await waitFor(() => expect(reads(db)).toBeGreaterThan(before + 1));
		expect(screen.getAllByText(NOTICE)).toHaveLength(1);
	});

	it("appears after a reconnection when the extension went away", async () => {
		sampleModule();
		const realtime = installRealtime();
		const { db } = await renderApp("/w/acme/ext/sample/hello", {
			db: { instance: withExtension() },
		});
		await screen.findByText("Ruta del módulo");
		await waitFor(() => expect(realtime.open).toBe(1));
		instanceAs(db, makeInstance());
		act(() => realtime.drop());
		expect(await screen.findByText(NOTICE, {}, { timeout: 6000 })).toBeTruthy();
		// The module stays until the page reloads.
		expect(screen.getByText("Ruta del módulo")).toBeInTheDocument();
	}, 10_000);

	it("does not appear while /instance says what the page loaded", async () => {
		sampleModule();
		const realtime = installRealtime();
		const { db } = await renderApp("/w/acme/ext/sample/hello", {
			db: { instance: withExtension() },
		});
		await screen.findByText("Ruta del módulo");
		await waitFor(() => expect(realtime.open).toBe(1));
		const before = db.reads.length;
		act(() => realtime.event(themeEvent(1)));
		await waitFor(() => expect(db.reads.slice(before)).toContain("/instance"));
		await new Promise((r) => setTimeout(r, 50));
		expect(screen.queryByText(NOTICE)).toBeNull();
	});
});

describe("a brand changed while the extension is active", () => {
	it("a live `theme` asks for /instance again, and the sign-in screens follow it", async () => {
		const reads = (db: FakeDb) =>
			db.reads.filter((r) => r === "/instance").length;
		const realtime = installRealtime();
		// Control: with Pulso's brand the sign-in screens say it.
		const { db, go } = await renderApp("/unsubscribe/un-enlace", {});
		expect(await screen.findByText("Funciona con Pulso")).toBeInTheDocument();
		await go("/w/acme/p/PUL/board");
		await screen.findByRole("navigation", { name: "Secciones del proyecto" });
		await waitFor(() => expect(realtime.open).toBe(1));
		const before = reads(db);
		db.instance = makeInstance({
			branding: { showPoweredBy: false, appName: "Acme", mcpName: "pulso" },
		});
		// The theme itself did not change: the event carries the same version.
		act(() =>
			realtime.event({ type: "theme", workspaceId: "w1", version: 0, at: 1 }),
		);
		await waitFor(() => expect(reads(db)).toBeGreaterThan(before));
		await go("/unsubscribe/un-enlace");
		await screen.findByRole("heading", { level: 1 });
		expect(screen.queryByText("Funciona con Pulso")).toBeNull();
	});
});

function tableView(over: Partial<FakeView> = {}): FakeView {
	const config: ViewConfig = {
		layout: "ext:sample.table",
		filter: { conditions: [] },
		sort: { field: "rank", dir: "asc" },
		groupBy: "status",
	};
	return {
		id: "v1",
		workspaceId: "w1",
		projectId: "p1",
		ownerId: "u1",
		name: "Mesa",
		shared: true,
		config,
		createdAt: 1_700_000_000_000,
		updatedAt: 1_700_000_000_000,
		...over,
	};
}
