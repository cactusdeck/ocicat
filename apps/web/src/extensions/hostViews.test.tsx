import type { InstanceDTO, TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import * as ReactDom from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	followProjectTasks,
	holdProject,
	invalidateAll,
} from "../realtime/invalidate";
import {
	makeField,
	makeInstance,
	makeMember,
	makeMilestone,
	makeTask,
	makeUser,
} from "../testing/fixtures";
import { renderApp } from "../testing/render";
import { installRealtime } from "../testing/server";
import { setChunkImporterForTests } from "./loader";
import type { ProjectView, WebHost, WebParts } from "./registry";

const CHUNK = "/ext/sample/0123456789ab/main.js";
const instance = (): InstanceDTO =>
	makeInstance({ extension: { id: "sample", version: "1.0.0", web: CHUNK } });
const VIEW = "/w/acme/p/PUL/view/ext:sample.focus";

const tasks = (): TaskSummaryDTO[] => [
	makeTask({ number: 1, title: "Preparar el lanzamiento" }),
	makeTask({ number: 2, title: "Escribir las notas" }),
	makeTask({ number: 3, title: "Revisar precios" }),
];

/** What the module's view saw on its last paint, and every change it was told of. */
let seen: {
	view: ProjectView | null;
	changes: Array<readonly string[] | "project">;
	log: string[];
	qc: QueryClient | null;
};

/** The host the module's `register` got (the components below read it as the chunk would). */
let hostSeen: WebHost | null = null;
function useHost(): WebHost {
	if (!hostSeen) throw new Error("not registered");
	return hostSeen;
}

/** Painted through `host.lib.reactDom.createPortal`: it reads Pulso's frame from inside the portal. */
function InPortal() {
	const { project, workspace } = useHost().views.useProjectView();
	return (
		<p data-testid="portal">
			Portal de {project.name} en {workspace.slug}
		</p>
	);
}

/** The module's project view, built only with `host.views` and `host.lib.reactDom`. */
function Focus({ projectKey }: { projectKey: string }) {
	const host = useHost();
	const view = host.views.useProjectView();
	const openTask = host.views.useOpenTask();
	seen.qc = host.lib.query.useQueryClient();
	host.views.useTaskChanges((change) => {
		seen.log.push("change");
		seen.changes.push(change);
	});
	seen.view = view;
	const { FilterBar } = host.views;
	return (
		<div>
			<p>
				Vista de {projectKey}: {view.project.name}
			</p>
			<button type="button" onClick={(e) => openTask("PUL-3", e.currentTarget)}>
				Abrir la tercera
			</button>
			<input
				aria-label="Referencia"
				onKeyDown={(e) => {
					if (e.key === "Enter") openTask("PUL-2");
				}}
			/>
			<FilterBar
				counts={{ total: 2, scopeTotal: 3 }}
				ignoredConditions={["cf:f1"]}
			/>
			{host.lib.reactDom.createPortal(<InPortal />, document.body)}
		</div>
	);
}

const PIECES = {
	view: (host: WebHost) => void host.views.useProjectView(),
	open: (host: WebHost) => void host.views.useOpenTask(),
	changes: (host: WebHost) => host.views.useTaskChanges(() => {}),
};

/** A page of the module that uses one piece of `host.views` outside any project view. */
function Outside({ use }: { use: keyof typeof PIECES | "bar" }) {
	const host = useHost();
	if (use === "bar") return <host.views.FilterBar />;
	PIECES[use](host);
	return <p>No debería pintarse</p>;
}

/** A neutral module with one project view (`ext:sample.focus`) and pages outside any. */
function focusModule(over: Partial<WebParts> = {}) {
	seen = { view: null, changes: [], log: [], qc: null };
	const register = vi.fn(async (host: WebHost): Promise<WebParts> => {
		hostSeen = host;
		return {
			routes: (["view", "open", "changes", "bar"] as const).map((use) => ({
				path: `outside-${use}`,
				element: <Outside use={use} />,
			})),
			layouts: [{ name: "focus", label: () => "Enfoque", element: Focus }],
			...over,
		};
	});
	setChunkImporterForTests(async () => ({ default: register }));
	return { register };
}

afterEach(() => {
	setChunkImporterForTests(null);
	vi.restoreAllMocks();
	hostSeen = null;
});

const lookupsLoaded = async () =>
	waitFor(() => expect(seen.view?.lookups ?? null).not.toBeNull());

describe("a module's project view", () => {
	it("gets the project of the route and the filter of `?f=`, read as the list reads it", async () => {
		focusModule();
		const { path, user } = await renderApp(`${VIEW}?f=priority:high`, {
			db: { instance: instance(), tasks: tasks() },
		});
		expect(await screen.findByText("Vista de PUL: Pulso")).toBeInTheDocument();
		expect(seen.view?.project.key).toBe("PUL");
		expect(seen.view?.workspace.slug).toBe("acme");
		expect(seen.view?.filter).toEqual({
			conditions: [{ field: "priority", op: "is", values: ["high"] }],
		});
		expect(seen.view?.isGuest).toBe(false);
		expect(seen.view?.archived).toBe(false);
		expect(seen.view?.rights.write).toBe(true);
		// The same sentence as the list with that address, and the counts as the module got them.
		const bar = await screen.findByRole("group", { name: "Filtros" });
		expect(bar).toHaveTextContent("Tareas donde");
		await within(bar).findByRole("button", { name: /prioridad es Alta/ });
		expect(within(bar).getByText("Mostrando 2 de 3")).toBeInTheDocument();
		// Changing it on the bar changes the address, and the view gets it.
		await user.click(
			within(bar).getByRole("button", { name: "Limpiar filtros" }),
		);
		await waitFor(() => expect(path()).toBe(VIEW));
		await waitFor(() => expect(seen.view?.filter).toEqual({ conditions: [] }));
	});

	it("gives the project's lookups once they are loaded, with its epics", async () => {
		focusModule();
		await renderApp(VIEW, {
			db: {
				instance: instance(),
				tasks: [
					...tasks(),
					makeTask({ number: 4, title: "Gran tema", type: "epic" }),
				],
				milestones: [makeMilestone()],
			},
		});
		await lookupsLoaded();
		const lookups = seen.view?.lookups;
		expect(lookups?.statuses.map((s) => s.id)).toEqual([
			"p1-s1",
			"p1-s2",
			"p1-s3",
			"p1-s4",
			"p1-s5",
		]);
		expect(lookups?.milestones.map((m) => m.id)).toEqual(["m1"]);
		await waitFor(() =>
			expect(seen.view?.lookups?.epics).toEqual([
				{ id: "t4", ref: "PUL-4", title: "Gran tema" },
			]),
		);
	});

	it("for a guest: no milestones in the lookups and no milestone condition in the filter", async () => {
		focusModule();
		const ana = makeUser();
		const beto = makeUser({ id: "u2", name: "Beto Ruiz" });
		await renderApp(`${VIEW}?f=milestone:m1;priority:high`, {
			db: {
				instance: instance(),
				tasks: tasks(),
				milestones: [makeMilestone()],
				session: "u2",
				users: [ana, beto],
				guestGrants: ["p1"],
				members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
			},
		});
		await lookupsLoaded();
		expect(seen.view?.isGuest).toBe(true);
		expect(seen.view?.lookups?.milestones).toEqual([]);
		expect(seen.view?.filter.conditions).toEqual([
			{ field: "priority", op: "is", values: ["high"] },
		]);
	});

	it("says an archived project is archived", async () => {
		focusModule();
		await renderApp("/w/acme/p/OLD/view/ext:sample.focus", {
			db: { instance: instance() },
		});
		await screen.findByText("Vista de OLD: Archivo viejo");
		expect(seen.view?.archived).toBe(true);
	});

	it("`refreshRights` asks for the project's details again", async () => {
		focusModule();
		await renderApp(VIEW, { db: { instance: instance() } });
		await screen.findByText("Vista de PUL: Pulso");
		const details = () =>
			seen.qc?.getQueryState(["workspaces", "w1", "projects", "detail", "PUL"])
				?.dataUpdateCount ?? 0;
		const before = details();
		expect(before).toBeGreaterThan(0);
		await act(() => seen.view?.refreshRights() ?? Promise.resolve());
		expect(details()).toBeGreaterThan(before);
	});

	it("the bar marks a condition the module's search left out", async () => {
		focusModule();
		const f = new URLSearchParams({ f: "cf%3Af1:o1" }).toString();
		await renderApp(`${VIEW}?${f}`, {
			db: { instance: instance(), tasks: tasks(), customFields: [makeField()] },
		});
		const bar = await screen.findByRole("group", { name: "Filtros" });
		// The field exists, but the module's search said it left the condition out.
		await within(bar).findByRole("button", { name: /^\(campo borrado\) es/ });
	});

	it("`useOpenTask` opens the task in Pulso's panel, and the focus goes back where it was", async () => {
		focusModule();
		const { user, path } = await renderApp(VIEW, {
			db: { instance: instance(), tasks: tasks() },
		});
		const button = await screen.findByRole("button", {
			name: "Abrir la tercera",
		});
		await user.click(button);
		const dialog = await screen.findByRole("dialog");
		expect(
			await within(dialog).findByRole("heading", {
				level: 2,
				name: "Revisar precios",
			}),
		).toBeInTheDocument();
		expect(path()).toBe(`${VIEW}?peek=PUL-3`);
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(button).toHaveFocus());
		// Without an element: the one that had the focus when it opened.
		const field = screen.getByRole("textbox", { name: "Referencia" });
		await user.click(field);
		await user.keyboard("{Enter}");
		await within(await screen.findByRole("dialog")).findByRole("heading", {
			level: 2,
			name: "Escribir las notas",
		});
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(field).toHaveFocus());
	});

	it("`lib.reactDom.createPortal` paints in the body, inside Pulso's tree (its context reaches it)", async () => {
		focusModule();
		await renderApp(VIEW, { db: { instance: instance() } });
		const portal = await screen.findByTestId("portal");
		expect(portal.parentElement).toBe(document.body);
		// Read inside the portal, from Pulso's context: the portal is in Pulso's React tree.
		expect(portal).toHaveTextContent("Portal de Pulso en acme");
		expect(hostSeen?.lib.reactDom.createPortal).toBe(ReactDom.createPortal);
		expect(hostSeen?.lib.reactDom.flushSync).toBe(ReactDom.flushSync);
	});

	it("outside a module's project view the hooks throw, and only that piece is left out", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		focusModule();
		const outside = (args: unknown[]) =>
			String(args[0]).includes(
				"Solo dentro de una vista de proyecto de la extensión",
			);
		const { go } = await renderApp("/w/acme/ext/sample/outside-view", {
			db: { instance: instance() },
		});
		await waitFor(() =>
			expect(warn.mock.calls.filter(outside)).toHaveLength(1),
		);
		for (const [i, use] of ["open", "changes", "bar"].entries()) {
			go(`/w/acme/ext/sample/outside-${use}`);
			await waitFor(() =>
				expect(warn.mock.calls.filter(outside)).toHaveLength(i + 2),
			);
		}
		expect(screen.queryByText("No debería pintarse")).toBeNull();
		expect(screen.queryByRole("group", { name: "Filtros" })).toBeNull();
	});
});

describe("a module's view hears of task changes after Pulso's own refresh", () => {
	const event = (over: Record<string, unknown>) =>
		({
			workspaceId: "w1",
			actorId: "u2",
			at: 1,
			...over,
		}) as Parameters<ReturnType<typeof installRealtime>["event"]>[0];

	async function open() {
		const realtime = installRealtime();
		focusModule();
		await renderApp(VIEW, { db: { instance: instance(), tasks: tasks() } });
		await screen.findByText("Vista de PUL: Pulso");
		await waitFor(() => expect(realtime.open).toBe(1));
		const qc = seen.qc;
		if (!qc) throw new Error("no query client");
		// What Pulso marks stale, in the same log as the changes the view hears of.
		const invalidate = qc.invalidateQueries.bind(qc);
		vi.spyOn(qc, "invalidateQueries").mockImplementation((...args) => {
			seen.log.push("invalidate");
			return invalidate(...args);
		});
		// The first `watching` may already have told the view: start counting from here.
		await new Promise((r) => setTimeout(r, 200));
		seen.changes.length = 0;
		seen.log.length = 0;
		return realtime;
	}

	it("a task of the project: its id, after the invalidation; of another project: nothing", async () => {
		const realtime = await open();
		act(() =>
			realtime.event(
				event({
					type: "task",
					op: "updated",
					projectId: "p1",
					taskId: "t3",
					ref: "PUL-3",
				}),
			),
		);
		await waitFor(() => expect(seen.changes).toEqual([["t3"]]));
		expect(seen.log.indexOf("invalidate")).toBeGreaterThanOrEqual(0);
		expect(seen.log.indexOf("invalidate")).toBeLessThan(
			seen.log.indexOf("change"),
		);
		act(() =>
			realtime.event(
				event({
					type: "task",
					op: "updated",
					projectId: "p2",
					taskId: "o1",
					ref: "OPS-1",
				}),
			),
		);
		act(() =>
			realtime.event(
				event({
					type: "comments",
					projectId: "p1",
					taskId: "t3",
					ref: "PUL-3",
				}),
			),
		);
		await new Promise((r) => setTimeout(r, 400));
		expect(seen.changes).toEqual([["t3"]]);
	});

	it("a change of many (the project's event) is 'project'; so is a label deleted in the workspace", async () => {
		const realtime = await open();
		act(() =>
			realtime.event(
				event({ type: "project", op: "updated", projectId: "p1" }),
			),
		);
		await waitFor(() => expect(seen.changes).toEqual(["project"]));
		act(() =>
			realtime.event(
				event({ type: "project", op: "updated", projectId: "p2" }),
			),
		);
		await new Promise((r) => setTimeout(r, 400));
		expect(seen.changes).toEqual(["project"]);
		act(() => realtime.event(event({ type: "labels", projectId: null })));
		await waitFor(() => expect(seen.changes).toEqual(["project", "project"]));
	});

	it("a reconnection is 'project'", async () => {
		const realtime = await open();
		act(() => realtime.drop());
		await waitFor(() => expect(seen.changes).toContain("project"), {
			timeout: 8000,
		});
	}, 15_000);

	it("while the project is held, its task changes wait for the release", async () => {
		const realtime = await open();
		const release = holdProject("p1");
		act(() =>
			realtime.event(
				event({
					type: "task",
					op: "moved",
					projectId: "p1",
					taskId: "t2",
					ref: "PUL-2",
				}),
			),
		);
		await new Promise((r) => setTimeout(r, 400));
		expect(seen.changes).toEqual([]);
		act(() => release());
		await waitFor(() => expect(seen.changes).toEqual([["t2"]]));
	});

	it("a listener that throws is a warning: Pulso's refresh and the other listeners go on", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const heard = vi.fn();
		const stops = [
			followProjectTasks({
				workspaceId: "w1",
				projectId: "p1",
				onChange: () => {
					throw new Error("roto");
				},
			}),
			followProjectTasks({
				workspaceId: "w1",
				projectId: "p1",
				onChange: heard,
			}),
		];
		try {
			expect(() => invalidateAll(new QueryClient())).not.toThrow();
			expect(heard).toHaveBeenCalledWith("project");
			expect(warn).toHaveBeenCalled();
		} finally {
			for (const stop of stops) stop();
		}
	});

	it("the first connection tells a view that followed after its `watch` left nothing; an older one, 'project'", () => {
		const heard = vi.fn();
		const stop = followProjectTasks({
			workspaceId: "w1",
			projectId: "p1",
			onChange: heard,
		});
		try {
			// `watching` for a `watch` sent before the view followed: what it loaded is fresh.
			invalidateAll(new QueryClient(), undefined, undefined, Date.now() - 1000);
			expect(heard).not.toHaveBeenCalled();
			// ...sent after: what it loaded before may have missed a change.
			invalidateAll(new QueryClient(), undefined, undefined, Date.now() + 1000);
			expect(heard).toHaveBeenCalledWith("project");
			// A reconnection says nothing of when: always.
			heard.mockClear();
			invalidateAll(new QueryClient());
			expect(heard).toHaveBeenCalledWith("project");
		} finally {
			stop();
		}
	});
});
