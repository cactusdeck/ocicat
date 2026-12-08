import type { TaskEventDTO } from "@cactusdeck/pulso-shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeEvent,
	makeMember,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const PAGE = "/w/acme/settings/agents";
const SID = "abcd1234.mcp-0001";
const asBeto = {
	session: "u2",
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
};

const change = (n: number, over: Partial<TaskEventDTO> = {}) =>
	makeEvent({
		id: `e0000${String(n).padStart(2, "0")}`,
		taskId: "t1",
		kind: "title",
		data: { from: "A", to: "B" },
		via: "mcp",
		clientName: "Claude Code",
		tokenName: "laptop",
		agentSessionId: SID,
		createdAt: 1_700_000_000_000 + n * 1000,
		...over,
	});
const world = (events: TaskEventDTO[], db: Record<string, unknown> = {}) => ({
	db: { tasks: [makeTask({ number: 1 })], events, ...db },
});
const panel = async () =>
	within(await screen.findByRole("region", { name: "Sesiones de agentes" }));
const undoPosts = (db: { calls: { method: string; path: string }[] }) =>
	db.calls.filter((c) => c.method === "POST" && c.path.endsWith("/undo"));

describe("agent sessions panel", () => {
	it("lists the recent sessions with client, token and number of changes", async () => {
		await renderApp(PAGE, world([change(1), change(2), change(3)]));
		const p = await panel();
		const item = await p.findByRole("listitem");
		expect(item).toHaveTextContent("Claude Code");
		expect(item).toHaveTextContent("token «laptop»");
		expect(item).toHaveTextContent("3 cambios");
		expect(
			within(item).getByRole("button", { name: /Deshacer toda la sesión/ }),
		).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("says so when there are no sessions", async () => {
		await renderApp(PAGE, world([]));
		expect(
			await (await panel()).findByText(
				"Aún no hay cambios hechos por agentes.",
			),
		).toBeInTheDocument();
	});

	it("leaves out changes made on the web", async () => {
		await renderApp(
			PAGE,
			world([change(1, { via: "web", agentSessionId: null })]),
		);
		expect(
			await (await panel()).findByText(
				"Aún no hay cambios hechos por agentes.",
			),
		).toBeInTheDocument();
	});

	it("asks for confirmation with the number of changes, and does nothing until then", async () => {
		const { user, db } = await renderApp(
			PAGE,
			world([change(1), change(2), change(3)]),
		);
		await user.click(
			await screen.findByRole("button", { name: /Deshacer toda la sesión/ }),
		);
		const dialog = await screen.findByRole("dialog");
		expect(dialog).toHaveTextContent("Se deshacerán 3 cambios");
		expect(undoPosts(db)).toEqual([]);
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(undoPosts(db)).toEqual([]);
	});

	it("undoes the session and reports what it could not do (one skipped)", async () => {
		const { user, db } = await renderApp(
			PAGE,
			world([change(1), change(2), change(3)], {
				undoBlocked: { e000002: "changed_since" },
			}),
		);
		await user.click(
			await screen.findByRole("button", { name: /Deshacer toda la sesión/ }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Deshacer toda la sesión" }),
		);
		expect(undoPosts(db)).toEqual([
			expect.objectContaining({
				path: `/workspaces/w1/agent-sessions/${SID}/undo`,
			}),
		]);
		const result = (
			await screen.findByText(/Se deshicieron 2 cambios/)
		).closest("[role=status]");
		expect(result).not.toBeNull();
		expect(result).toHaveTextContent("Se deshicieron 2 cambios.");
		expect(result).toHaveTextContent(
			"1 no se pudo: alguien la cambió después.",
		);
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
	});

	it("says a whole session is undone, with nothing left to undo", async () => {
		await renderApp(
			PAGE,
			world([
				change(1, { undoneAt: 1_700_000_100_000 }),
				change(2, { undoneAt: 1_700_000_100_000 }),
			]),
		);
		const p = await panel();
		expect(await p.findByText("Deshecha")).toBeInTheDocument();
		expect(
			p.queryByRole("button", { name: /Deshacer toda la sesión/ }),
		).not.toBeInTheDocument();
	});

	it("shows the server's message when the session is too long to undo at once", async () => {
		const { user } = await renderApp(
			PAGE,
			world([change(1)], {
				failures: {
					[`POST /workspaces/w1/agent-sessions/${SID}/undo`]: {
						status: 422,
						code: "validation",
						message: "The session has more than 500 changes",
					},
				},
			}),
		);
		await user.click(
			await screen.findByRole("button", { name: /Deshacer toda la sesión/ }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Deshacer toda la sesión" }),
		);
		expect(
			await within(await screen.findByRole("dialog")).findByText(
				"The session has more than 500 changes",
			),
		).toBeInTheDocument();
	});

	it("shows each member only their own sessions; an admin sees everybody's, with the person", async () => {
		const events = [
			change(1, { actorId: "u2" }),
			change(2, {
				actorId: "u1",
				agentSessionId: "ffff0000.mcp-0002",
				clientName: "Cursor",
			}),
		];
		const first = await renderApp(PAGE, world(events, asBeto));
		const mine = await panel();
		expect(await mine.findAllByRole("listitem")).toHaveLength(1);
		expect(mine.queryByText("Cursor")).not.toBeInTheDocument();
		first.view.unmount();
		await renderApp(PAGE, world(events));
		const all = await panel();
		expect(await all.findAllByRole("listitem")).toHaveLength(2);
		expect(all.getByText(/Beto Ruiz/)).toBeInTheDocument();
	});

	it("counts only what is still to undo in the confirmation (a partly undone session)", async () => {
		const { user } = await renderApp(
			PAGE,
			world([
				change(1, { undoneAt: 1_700_000_100_000 }),
				change(2),
				change(3),
				change(4, { kind: "attachment_added", data: { name: "a.png" } }),
			]),
		);
		await user.click(
			await screen.findByRole("button", { name: /Deshacer toda la sesión/ }),
		);
		expect(await screen.findByRole("dialog")).toHaveTextContent(
			"Se deshacerán 2 cambios",
		);
	});

	const many = (undoable: number, others: number) => [
		...Array.from({ length: undoable }, (_, i) =>
			change(i + 1, { id: `e${String(i + 1).padStart(6, "0")}` }),
		),
		...Array.from({ length: others }, (_, i) =>
			change(undoable + i + 1, {
				id: `f${String(i + 1).padStart(6, "0")}`,
				kind: "attachment_added",
				data: { name: "a.png" },
			}),
		),
	];

	it("explains a session above the server's cap instead of offering a button that fails", async () => {
		await renderApp(PAGE, world(many(501, 5)));
		const p = await panel();
		expect(
			await p.findByText(/más de 500 cambios.*uno por uno/s),
		).toBeInTheDocument();
		expect(
			p.getByRole("button", { name: /Deshacer toda la sesión/ }),
		).toBeDisabled();
	});

	it("follows what would be undone, not every event: 480 undoable plus 30 attachments is allowed", async () => {
		const { user, db } = await renderApp(PAGE, world(many(480, 30)));
		const p = await panel();
		const button = await p.findByRole("button", {
			name: /Deshacer toda la sesión/,
		});
		expect(button).toBeEnabled();
		expect(p.queryByText(/uno por uno/)).not.toBeInTheDocument();
		await user.click(button);
		expect(await screen.findByRole("dialog")).toHaveTextContent(
			"Se deshacerán 480 cambios",
		);
		expect(undoPosts(db)).toEqual([]);
	});

	it("does not write 'de' with no name while people load, or for someone unknown", async () => {
		await renderApp(
			PAGE,
			world([change(1, { actorId: "ghost", agentSessionId: "g.mcp-1" })]),
		);
		const item = await (await panel()).findByRole("listitem");
		expect(item.textContent).not.toMatch(/de\s+·/);
	});

	it.each([
		["es", "Sesiones de agentes"],
		["en", "Agent sessions"],
	] as const)(
		"the undo button's accessible name starts with its visible text (%s)",
		async (locale, region) => {
			await renderApp(PAGE, {
				...world([change(1), change(2)]),
				db: {
					...world([change(1), change(2)]).db,
					users: [{ ...ana, locale }, beto],
				},
				locale,
			});
			const p = within(await screen.findByRole("region", { name: region }));
			const item = await p.findByRole("listitem");
			const button = within(item).getByRole("button");
			const visible = button.textContent?.trim() ?? "";
			const name = button.getAttribute("aria-label") ?? "";
			expect(visible.length).toBeGreaterThan(0);
			expect(name.startsWith(visible), `"${name}" / "${visible}"`).toBe(true);
			expect(name).toContain("Claude Code");
			await expectNoA11yViolations();
		},
	);
});
