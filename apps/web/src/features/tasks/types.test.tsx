import type { LiveEvent, TaskDetailDTO, TaskSummaryDTO } from "@ocicat/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	renderHook,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useDeleteTask, useRestoreTask } from "../../api/tasks";
import { showActivity } from "../../testing/activityTab";
import { makeEvent, makeTask, makeUser } from "../../testing/fixtures";
import { keepMoreDetailsOpen } from "../../testing/moreDetails";
import { renderApp } from "../../testing/render";
import { installFakeApi, installRealtime } from "../../testing/server";

/** PUL-1 plain task, PUL-2 an epic with one story (PUL-3), PUL-4 a bug, OPS-1 an epic of another project. */
const tasks = (): TaskSummaryDTO[] => [
	makeTask({ number: 1, title: "Prepare the launch" }),
	makeTask({ number: 2, title: "Launch v2", type: "epic" }),
	makeTask({
		number: 3,
		title: "Write the notes",
		type: "story",
		epicId: "t2",
	}),
	makeTask({ number: 4, title: "Fix the login", type: "bug" }),
	makeTask({
		id: "o1",
		number: 1,
		ref: "OPS-1",
		projectId: "p2",
		statusId: "p2-s1",
		title: "Operations epic",
		type: "epic",
	}),
];
const open = (ref = "PUL-1", db: Record<string, unknown> = {}, locale?: "en") =>
	renderApp(`/w/acme/t/${ref}`, {
		db: {
			tasks: tasks(),
			...(locale
				? { users: [makeUser({ locale }), makeUser({ id: "u2" })] }
				: {}),
			...db,
		},
		...(locale ? { locale } : {}),
	});
const patches = (
	db: { calls: { method: string; path: string; body: unknown }[] },
	id = "t1",
) => db.calls.filter((c) => c.method === "PATCH" && c.path === `/tasks/${id}`);
const searches = (db: { calls: { path: string; body: unknown }[] }) =>
	db.calls
		.filter((c) => c.path.endsWith("/tasks/search"))
		.map(
			(c) =>
				c.body as {
					filter: { conditions: { field: string; values: string[] }[] };
				},
		);
const rowOf = async (id: string) => {
	await waitFor(() =>
		expect(document.querySelector(`[data-task-id="${id}"]`)).not.toBeNull(),
	);
	return within(
		document.querySelector(`[data-task-id="${id}"]`) as HTMLElement,
	);
};

afterEach(() => {
	document.getElementById("ocicat-live")?.remove();
});

describe("type in the properties panel", () => {
	beforeEach(keepMoreDetailsOpen);

	it("shows the type and changes it", async () => {
		const { db, user } = await open();
		const select = await screen.findByRole("combobox", { name: "Tipo" });
		expect(select).toHaveTextContent("Tarea");
		await user.click(select);
		await user.click(await screen.findByRole("option", { name: "Bug" }));
		expect(screen.getByRole("combobox", { name: "Tipo" })).toHaveTextContent(
			"Bug",
		);
		await waitFor(() => expect(db.tasks[0]?.type).toBe("bug"));
		expect(patches(db)[0]?.body).toEqual({ type: "bug" });
	});

	it("opens the type with the T key", async () => {
		const { user } = await open();
		await screen.findByRole("combobox", { name: "Tipo" });
		await user.keyboard("t");
		expect(
			await screen.findByRole("option", { name: "Historia" }),
		).toBeInTheDocument();
	});

	it("keeps the old type and shows the server's message when an epic with tasks is changed", async () => {
		const { db, user } = await open("PUL-2");
		const select = await screen.findByRole("combobox", { name: "Tipo" });
		expect(select).toHaveTextContent("Épica");
		await user.click(select);
		await user.click(await screen.findByRole("option", { name: "Bug" }));
		expect(
			await screen.findByText("Esta épica tiene 1 tarea; quítalas primero"),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getByRole("combobox", { name: "Tipo" })).toHaveTextContent(
				"Épica",
			),
		);
		expect(db.tasks.find((x) => x.id === "t2")?.type).toBe("epic");
	});
});

describe("epic in the properties panel", () => {
	beforeEach(keepMoreDetailsOpen);

	it("offers only the epics of the project, and 'Sin épica'", async () => {
		const { user } = await open();
		const trigger = await screen.findByRole("button", { name: /Épica/ });
		expect(trigger).toHaveTextContent("Sin épica");
		await user.click(trigger);
		const panel = await screen.findByRole("dialog", { name: "Épica" });
		expect(
			await within(panel).findByRole("button", { name: /Launch v2/ }),
		).toBeInTheDocument();
		expect(
			within(panel).queryByText("Operations epic"),
		).not.toBeInTheDocument();
		expect(
			within(panel).getByRole("button", { name: "Sin épica" }),
		).toBeInTheDocument();
		// Typing narrows the list.
		await user.type(
			within(panel).getByRole("textbox", { name: "Buscar épica" }),
			"zzz",
		);
		expect(
			within(panel).queryByRole("button", { name: /Launch v2/ }),
		).not.toBeInTheDocument();
	});

	it("links the task to an epic and takes it off again", async () => {
		const { db, user } = await open();
		await user.click(await screen.findByRole("button", { name: /Épica/ }));
		const panel = await screen.findByRole("dialog", { name: "Épica" });
		await user.click(
			await within(panel).findByRole("button", { name: /Launch v2/ }),
		);
		await waitFor(() => expect(db.tasks[0]?.epicId).toBe("t2"));
		expect(patches(db)[0]?.body).toEqual({ epicId: "t2" });
		const trigger = await screen.findByRole("button", { name: /Épica/ });
		await waitFor(() => expect(trigger).toHaveTextContent("Launch v2"));

		await user.click(trigger);
		await user.click(
			await within(
				await screen.findByRole("dialog", { name: "Épica" }),
			).findByRole("button", { name: "Sin épica" }),
		);
		await waitFor(() => expect(db.tasks[0]?.epicId).toBeNull());
		expect(patches(db)[1]?.body).toEqual({ epicId: null });
	});

	it("an epic cannot have an epic: the field is not offered", async () => {
		await open("PUL-2");
		await screen.findByRole("combobox", { name: "Tipo" });
		expect(
			screen.queryByRole("button", { name: /Épica/ }),
		).not.toBeInTheDocument();
	});

	it("on an epic, counts its tasks and links to the filtered list", async () => {
		await open("PUL-2");
		const link = await screen.findByRole("link", {
			name: "1 tarea en esta épica",
		});
		expect(link).toHaveAttribute("href", "/w/acme/p/PUL/list?f=epic:t2");
	});

	it("says 'N tareas' in the plural", async () => {
		await open("PUL-2", {
			tasks: [
				...tasks(),
				makeTask({ number: 5, title: "Another story", epicId: "t2" }),
			],
		});
		expect(
			await screen.findByRole("link", { name: "2 tareas en esta épica" }),
		).toBeInTheDocument();
	});
});

describe("create sheet", () => {
	it("has a type under «Más detalles» and sends it", async () => {
		keepMoreDetailsOpen();
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"A story",
		);
		const select = within(dialog).getByRole("combobox", { name: "Tipo" });
		expect(select).toHaveTextContent("Tarea");
		await user.click(select);
		await user.click(await screen.findByRole("option", { name: "Historia" }));
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() =>
			expect(db.tasks.some((x) => x.title === "A story")).toBe(true),
		);
		const post = db.calls.find(
			(c) => c.method === "POST" && c.path === "/tasks",
		);
		expect((post?.body as { type: string } | undefined)?.type).toBe("story");
		expect(db.tasks.find((x) => x.title === "A story")?.type).toBe("story");
	});
});

describe("rows and cards", () => {
	it("a row shows the type icon (none for a plain task) and the epic name", async () => {
		await renderApp("/w/acme/p/PUL/list", { db: { tasks: tasks() } });
		const story = await rowOf("t3");
		expect(story.getByRole("img", { name: "Tipo: Historia" })).toBeVisible();
		expect(story.getByText("Launch v2")).toBeInTheDocument();
		const plain = await rowOf("t1");
		expect(plain.queryByRole("img", { name: /^Tipo:/ })).toBeNull();
		const bug = await rowOf("t4");
		expect(bug.getByRole("img", { name: "Tipo: Bug" })).toBeInTheDocument();
		expect(bug.queryByText("Launch v2")).toBeNull();
		const epic = await rowOf("t2");
		expect(epic.getByRole("img", { name: "Tipo: Épica" })).toBeInTheDocument();
	});

	it("a board card shows them too", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: { tasks: tasks() } });
		const story = await rowOf("t3");
		expect(story.getByRole("img", { name: "Tipo: Historia" })).toBeVisible();
		expect(story.getByText("Launch v2")).toBeInTheDocument();
		const plain = await rowOf("t1");
		expect(plain.queryByRole("img", { name: /^Tipo:/ })).toBeNull();
	});

	it("asks for the epics of the project once, not once per row", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: [
					...tasks(),
					makeTask({ number: 5, title: "Another story", epicId: "t2" }),
				],
			},
		});
		await rowOf("t5");
		await waitFor(async () =>
			expect((await rowOf("t5")).getByText("Launch v2")).toBeTruthy(),
		);
		const asked = searches(db).filter((b) =>
			b.filter.conditions.some(
				(c) => c.field === "type" && c.values.join() === "epic",
			),
		);
		expect(asked).toHaveLength(1);
		expect(
			db.calls.find(
				(c) =>
					c.path.endsWith("/tasks/search") &&
					(c.body as { limit?: number }).limit === 200,
			),
		).toBeDefined();
	});
});

describe("a sub-task shows its parent's epic", () => {
	beforeEach(keepMoreDetailsOpen);

	/** PUL-6 is a sub-task of PUL-3 (a story of the epic PUL-2) with no epic of its own. */
	const withChild = () => [
		...tasks(),
		makeTask({ number: 6, title: "Check the spelling", parentId: "t3" }),
	];

	it("on its row and card, dimmed and marked 'de la tarea padre'", async () => {
		await renderApp("/w/acme/p/PUL/list", { db: { tasks: withChild() } });
		const child = await rowOf("t6");
		expect(await child.findByText("Launch v2")).toBeInTheDocument();
		expect(child.getByText("de la tarea padre")).toBeInTheDocument();
		// The parent's own epic carries no such mark.
		const story = await rowOf("t3");
		expect(story.getByText("Launch v2")).toBeInTheDocument();
		expect(story.queryByText("de la tarea padre")).toBeNull();
	});

	it("in English too, on the board", async () => {
		await renderApp("/w/acme/p/PUL/board", {
			db: {
				tasks: withChild(),
				users: [makeUser({ locale: "en" }), makeUser({ id: "u2" })],
			},
			locale: "en",
		});
		const child = await rowOf("t6");
		expect(await child.findByText("Launch v2")).toBeInTheDocument();
		expect(child.getByText("from parent task")).toBeInTheDocument();
	});

	it("in its panel, as the epic it shows until it gets one of its own", async () => {
		const { db, user } = await open("PUL-6", { tasks: withChild() });
		const trigger = await screen.findByRole("button", { name: /Épica/ });
		await waitFor(() => expect(trigger).toHaveTextContent("Launch v2"));
		expect(trigger).toHaveTextContent("de la tarea padre");
		// Nothing was stored: choosing an epic sets its own.
		await user.click(trigger);
		await user.click(
			await within(
				await screen.findByRole("dialog", { name: "Épica" }),
			).findByRole("button", { name: /Launch v2/ }),
		);
		await waitFor(() =>
			expect(db.tasks.find((x) => x.id === "t6")?.epicId).toBe("t2"),
		);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Épica/ }),
			).not.toHaveTextContent("de la tarea padre"),
		);
	});

	it("is found by 'épica es'", async () => {
		await renderApp("/w/acme/p/PUL/list?f=epic:t2", {
			db: { tasks: withChild() },
		});
		expect(await screen.findByText("Check the spelling")).toBeInTheDocument();
	});

	it("is left out by 'sin épica'", async () => {
		await renderApp("/w/acme/p/PUL/list?f=epic:none", {
			db: { tasks: withChild() },
		});
		await screen.findByText("Fix the login");
		expect(screen.queryByText("Check the spelling")).toBeNull();
	});
});

describe("filters and grouping", () => {
	it("offers 'Tipo' and 'Épica' in 'Añadir filtro'", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("button", { name: "Añadir filtro" }),
		);
		expect(
			await screen.findByRole("menuitem", { name: "Tipo" }),
		).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "Épica" })).toBeInTheDocument();
	});

	it("filters by type", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/list?f=type:bug", {
			db: { tasks: tasks() },
		});
		await screen.findByText("Fix the login");
		expect(screen.queryByText("Write the notes")).toBeNull();
		expect(
			await screen.findByRole("button", { name: /tipo es Bug/ }),
		).toBeInTheDocument();
		expect(searches(db).at(-1)?.filter.conditions).toEqual([
			{ field: "type", op: "is", values: ["bug"] },
		]);
	});

	it("picks an epic by name, filters by it, and 'sin épica' keeps the rest", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("button", { name: "Añadir filtro" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Épica" }));
		await user.click(
			await screen.findByRole("checkbox", { name: "Launch v2" }),
		);
		await screen.findByText("Write the notes");
		await waitFor(() => expect(screen.queryByText("Fix the login")).toBeNull());
	});

	it("a saved epic filter reads the epic's name", async () => {
		await renderApp("/w/acme/p/PUL/list?f=epic:t2", {
			db: { tasks: tasks() },
		});
		expect(
			await screen.findByRole("button", { name: /épica es Launch v2/ }),
		).toBeInTheDocument();
		expect(await screen.findByText("Write the notes")).toBeInTheDocument();
		expect(screen.queryByText("Fix the login")).toBeNull();
	});

	it("'sin épica' leaves out the tasks of an epic", async () => {
		await renderApp("/w/acme/p/PUL/list?f=epic:none", {
			db: { tasks: tasks() },
		});
		await screen.findByText("Fix the login");
		expect(screen.queryByText("Write the notes")).toBeNull();
	});

	it("groups the list by type", async () => {
		await renderApp("/w/acme/p/PUL/list?group=type", {
			db: { tasks: tasks() },
		});
		for (const name of ["Tarea", "Historia", "Bug", "Épica"]) {
			expect(
				await screen.findByRole("heading", {
					level: 2,
					name: new RegExp(`^${name}`),
				}),
			).toBeInTheDocument();
		}
		const stories = (
			await screen.findByRole("heading", { level: 2, name: /^Historia/ })
		).closest("section") as HTMLElement;
		expect(await within(stories).findByText("Write the notes")).toBeTruthy();
		expect(within(stories).queryByText("Fix the login")).toBeNull();
	});
});

describe("history lines", () => {
	const events = [
		makeEvent({ id: "e1", kind: "type", data: { from: "task", to: "bug" } }),
		makeEvent({
			id: "e2",
			kind: "epic",
			data: { from: null, to: "t2" },
		}),
	];
	it("reads type and epic changes in Spanish", async () => {
		await open("PUL-1", { events });
		await showActivity();
		expect(
			await screen.findByText("Ana Perez cambió el tipo de Tarea a Bug"),
		).toBeInTheDocument();
		expect(
			await screen.findByText(/Ana Perez cambió la épica de ninguna a/),
		).toBeInTheDocument();
	});
	it("and in English", async () => {
		await open("PUL-1", { events }, "en");
		await showActivity();
		expect(
			await screen.findByText("Ana Perez changed the type from Task to Bug"),
		).toBeInTheDocument();
		expect(
			await screen.findByText(/Ana Perez changed the epic from none to/),
		).toBeInTheDocument();
	});
});

describe("an epic in the trash", () => {
	beforeEach(keepMoreDetailsOpen);

	const live = (op: "deleted" | "restored"): LiveEvent => ({
		type: "task",
		op,
		workspaceId: "w1",
		projectId: "p1",
		taskId: "t2",
		ref: "PUL-2",
		actorId: "u2",
		at: Date.now(),
	});
	const send = async (rt: ReturnType<typeof installRealtime>, e: LiveEvent) =>
		act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event(e);
		});

	it("its tasks lose the epic name in the list, and get it back when it is restored", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		const story = await rowOf("t3");
		await waitFor(() => expect(story.getByText("Launch v2")).toBeTruthy());

		const epic = db.tasks.find((x) => x.id === "t2") as TaskSummaryDTO;
		db.tasks = db.tasks.filter((x) => x.id !== "t2");
		db.deletedTasks.push(epic);
		await send(rt, live("deleted"));
		await waitFor(async () =>
			expect((await rowOf("t3")).queryByText("Launch v2")).toBeNull(),
		);

		db.deletedTasks = [];
		db.tasks.push(epic);
		await send(rt, live("restored"));
		await waitFor(async () =>
			expect((await rowOf("t3")).getByText("Launch v2")).toBeTruthy(),
		);
	});

	it("a task open on its page loses the epic and gets it back", async () => {
		const rt = installRealtime();
		const { db } = await open("PUL-3");
		const trigger = await screen.findByRole("button", { name: /Épica/ });
		await waitFor(() => expect(trigger).toHaveTextContent("Launch v2"));

		const epic = db.tasks.find((x) => x.id === "t2") as TaskSummaryDTO;
		db.tasks = db.tasks.filter((x) => x.id !== "t2");
		db.deletedTasks.push(epic);
		await send(rt, live("deleted"));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: /Épica/ })).toHaveTextContent(
				"Sin épica",
			),
		);

		db.deletedTasks = [];
		db.tasks.push(epic);
		await send(rt, live("restored"));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: /Épica/ })).toHaveTextContent(
				"Launch v2",
			),
		);
	});

	it("the person who trashes or restores the epic marks every cached task stale", async () => {
		const qc = new QueryClient();
		installFakeApi({ tasks: tasks() });
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={qc}>{children}</QueryClientProvider>
		);
		const epic = {
			...tasks()[1],
			project: { id: "p1" },
		} as unknown as TaskDetailDTO;
		const linked = ["tasks", "t3"] as const;
		const mark = () => qc.setQueryData(linked, { id: "t3", epic: "x" });
		const del = renderHook(() => useDeleteTask(), { wrapper });
		mark();
		await act(() => del.result.current.mutateAsync(epic));
		expect(qc.getQueryState(linked)?.isInvalidated).toBe(true);

		const restore = renderHook(() => useRestoreTask(), { wrapper });
		qc.setQueryData(linked, { id: "t3", epic: null });
		await act(() => restore.result.current.mutateAsync("t2"));
		expect(qc.getQueryState(linked)?.isInvalidated).toBe(true);
	});
});
