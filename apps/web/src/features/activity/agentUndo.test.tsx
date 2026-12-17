import type { TaskEventDTO } from "@ocicat/shared";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { showActivity } from "../../testing/activityTab";
import {
	makeEvent,
	makeMember,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { isUndoable } from "./UndoButton";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const asBeto = {
	session: "u2",
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
};
const asGuestBeto = {
	session: "u2",
	guestGrants: ["p1"],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
};

const byAgent = (over: Partial<TaskEventDTO> = {}) =>
	makeEvent({
		id: "e000010",
		kind: "title",
		data: { from: "Before", to: "After" },
		via: "mcp",
		clientName: "Claude Code",
		tokenName: "laptop",
		agentSessionId: "abcd1234.mcp-0001",
		...over,
	});
/** The task page on its «Actividad» tab, where the history is. */
const open = async (
	events: TaskEventDTO[],
	db: Record<string, unknown> = {},
) => {
	const result = await renderApp("/w/acme/t/PUL-1", {
		db: {
			tasks: [makeTask({ number: 1, title: "With history" })],
			events,
			...db,
		},
	});
	await showActivity();
	return result;
};
const undoCalls = (db: { calls: { method: string; path: string }[] }) =>
	db.calls.filter((c) => c.path.endsWith("/undo"));

describe("history lines made through MCP", () => {
	it("name the person, the client and the token", async () => {
		await open([byAgent()]);
		expect(
			await screen.findByText(
				"Ana Perez vía MCP (Claude Code) cambió el título de «Before» a «After» · token «laptop»",
				{ exact: false },
			),
		).toBeInTheDocument();
	});

	it("say only 'vía MCP' for an agent member with no client or token", async () => {
		await open([byAgent({ clientName: null, tokenName: null, actorId: "u1" })]);
		expect(
			await screen.findByText(/^Ana Perez vía MCP cambió el título/),
		).toBeInTheDocument();
		expect(screen.queryByText(/token «/)).not.toBeInTheDocument();
	});

	it("do not change for a change made in the web", async () => {
		await open([
			makeEvent({
				kind: "title",
				data: { from: "A", to: "B" },
			}),
		]);
		const line = await screen.findByText(/^Ana Perez cambió el título/);
		expect(line.textContent).not.toMatch(/MCP|token/);
		expect(
			screen.queryByRole("button", { name: "Deshacer" }),
		).not.toBeInTheDocument();
	});
});

describe("undoing a change made through MCP", () => {
	it("undoes it and says so, from then on and after reloading the history", async () => {
		const { user, db } = await open([byAgent()]);
		await user.click(await screen.findByRole("button", { name: "Deshacer" }));
		expect(await screen.findByText("Deshecho")).toBeInTheDocument();
		expect(undoCalls(db)).toEqual([
			expect.objectContaining({
				method: "POST",
				path: "/events/e000010/undo",
			}),
		]);
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "Deshacer" }),
			).not.toBeInTheDocument(),
		);
		expect(screen.getByText("Deshecho")).toBeInTheDocument();
	});

	it("shows an event that was already undone as 'Deshecho', with no button", async () => {
		await open([byAgent({ undoneAt: 1_700_000_100_000 })]);
		expect(await screen.findByText("Deshecho")).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Deshacer" }),
		).not.toBeInTheDocument();
	});

	it("says someone changed it afterwards (changed_since) and keeps the line as it was", async () => {
		const { user } = await open([byAgent()], {
			undoBlocked: { e000010: "changed_since" },
		});
		await user.click(await screen.findByRole("button", { name: "Deshacer" }));
		expect(
			await screen.findByText("No se pudo: alguien la cambió después"),
		).toBeInTheDocument();
		expect(screen.queryByText("Deshecho")).not.toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Deshacer" }),
		).toBeInTheDocument();
	});

	it("says it cannot be undone when the server says so (not_undoable)", async () => {
		const { user } = await open([byAgent()], {
			undoBlocked: { e000010: "not_undoable" },
		});
		await user.click(await screen.findByRole("button", { name: "Deshacer" }));
		expect(
			await screen.findByText("Este cambio ya no se puede deshacer"),
		).toBeInTheDocument();
	});

	it("shows a failed request as an error, not as undone", async () => {
		const { user } = await open([byAgent()], {
			failures: {
				"POST /events/e000010/undo": {
					status: 500,
					code: "internal",
					message: "Falló",
				},
			},
		});
		await user.click(await screen.findByRole("button", { name: "Deshacer" }));
		expect(
			await screen.findByText("No pudimos deshacerlo. Inténtalo otra vez."),
		).toBeInTheDocument();
		expect(screen.queryByText("Deshecho")).not.toBeInTheDocument();
	});

	it("offers no button on kinds an undo cannot reverse, nor on the undo's own line", async () => {
		await open([
			byAgent({
				id: "e000011",
				kind: "attachment_added",
				data: { name: "a.png" },
			}),
			byAgent({
				id: "e000012",
				data: { from: "After", to: "Before", undoOf: "e000010" },
			}),
		]);
		await screen.findByText(/adjuntó/);
		expect(
			screen.queryByRole("button", { name: "Deshacer" }),
		).not.toBeInTheDocument();
	});

	it("is for the person who made it or an admin, never for another member or a guest", async () => {
		const mine = byAgent({ actorId: "u2" });
		const hers = byAgent({ id: "e000020", actorId: "u1" });
		const first = await open([mine, hers], asBeto);
		// Beto sees "Deshacer" only on his own line.
		const buttons = await screen.findAllByRole("button", { name: "Deshacer" });
		expect(buttons).toHaveLength(1);
		first.view.unmount();
		await open([mine], asGuestBeto);
		await screen.findByText(/vía MCP/);
		expect(
			screen.queryByRole("button", { name: "Deshacer" }),
		).not.toBeInTheDocument();
	});

	it("an admin may undo what an agent of someone else did", async () => {
		await open([byAgent({ actorId: "u2" })]);
		expect(
			await screen.findByRole("button", { name: "Deshacer" }),
		).toBeInTheDocument();
	});

	it("has no accessibility violations, with the result announced in a status region", async () => {
		const { user } = await open([byAgent()], {
			undoBlocked: { e000010: "changed_since" },
		});
		await user.click(await screen.findByRole("button", { name: "Deshacer" }));
		// The result is in a live region, so it is announced without moving the focus.
		const message = await screen.findByText(
			"No se pudo: alguien la cambió después",
		);
		expect(message).toHaveAttribute("role", "status");
		await expectNoA11yViolations();
	});

	it("keeps the focus inside the line after undoing, never on the page body", async () => {
		const { user } = await open([byAgent()]);
		await user.click(await screen.findByRole("button", { name: "Deshacer" }));
		const message = await screen.findByText("Deshecho");
		await waitFor(() => expect(document.activeElement).toBe(message));
	});
});

describe("undoing a change of a system run", () => {
	/** A change one run of an extension made: the system actor with a name and the run's id. */
	const byRun = (over: Partial<TaskEventDTO> = {}) =>
		makeEvent({
			id: "e000030",
			actorId: null,
			via: "system",
			kind: "title",
			data: { from: "Before", to: "After" },
			clientName: "⚙ R",
			agentSessionId: "ext:job-1",
			...over,
		});

	it("is undoable only with the run's id", () => {
		expect(isUndoable(byRun())).toBe(true);
		expect(isUndoable(byRun({ agentSessionId: null }))).toBe(false);
		expect(isUndoable(byRun({ agentSessionId: undefined }))).toBe(false);
		expect(
			isUndoable(
				byRun({ data: { from: "After", to: "Before", undoOf: "e000029" } }),
			),
		).toBe(false);
	});

	it("a workspace admin can undo it", async () => {
		const { user, db } = await open([byRun()]);
		await screen.findByText(/⚙ R/);
		await user.click(screen.getByRole("button", { name: "Deshacer" }));
		expect(await screen.findByText("Deshecho")).toBeInTheDocument();
		expect(undoCalls(db)).toEqual([
			expect.objectContaining({ method: "POST", path: "/events/e000030/undo" }),
		]);
	});

	it("a member is not offered it, nor is a system change without a run", async () => {
		const first = await open([byRun()], asBeto);
		await screen.findByText(/⚙ R/);
		expect(screen.queryByRole("button", { name: "Deshacer" })).toBeNull();
		first.view.unmount();
		await open([byRun({ agentSessionId: null })]);
		await screen.findByText(/⚙ R/);
		expect(screen.queryByRole("button", { name: "Deshacer" })).toBeNull();
	});
});
