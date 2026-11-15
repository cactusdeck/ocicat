import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTask } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const MARK = "Editada por un agente";

describe("the 'edited by an agent' mark", () => {
	it("shows on the board card of a task whose last change came through MCP, and only there", async () => {
		await renderApp("/w/acme/p/PUL/board", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Hecha por agente",
						editedByAgent: true,
					}),
					makeTask({ number: 2, title: "Hecha por Ana" }),
				],
			},
		});
		const card = (await screen.findByText("Hecha por agente")).closest("li");
		expect(card).not.toBeNull();
		expect(
			within(card as HTMLElement).getByRole("img", { name: MARK }),
		).toBeInTheDocument();
		const other = screen.getByText("Hecha por Ana").closest("li");
		expect(
			within(other as HTMLElement).queryByRole("img", { name: MARK }),
		).not.toBeInTheDocument();
	});

	it("shows on the row of the list", async () => {
		await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Hecha por agente",
						editedByAgent: true,
					}),
					makeTask({ number: 2, title: "Hecha por Ana" }),
				],
			},
		});
		const row = (await screen.findByText("Hecha por agente")).closest("li");
		expect(
			within(row as HTMLElement).getByRole("img", { name: MARK }),
		).toBeInTheDocument();
		expect(screen.getAllByRole("img", { name: MARK })).toHaveLength(1);
		await expectNoA11yViolations();
	});
});

describe("'Tomada por' in the task", () => {
	const claim = (expiresAt: number) => ({
		userId: "u2",
		name: "Agente de pruebas",
		expiresAt,
	});
	const clock = (ms: number) =>
		new Intl.DateTimeFormat("es", {
			hour: "2-digit",
			minute: "2-digit",
		}).format(new Date(ms));

	// Only `Date` is faked, so timers, msw and the page keep running for real.
	const at = (hour: number, minute: number) =>
		vi.useFakeTimers({
			toFake: ["Date"],
			now: new Date(2026, 10, 10, hour, minute, 0),
		});
	afterEach(() => vi.useRealTimers());

	it("says who holds the task and until when, in the viewer's language", async () => {
		at(12, 0);
		const until = Date.now() + 30 * 60_000;
		await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({ number: 1, title: "Reservada", claim: claim(until) }),
				],
			},
		});
		const note = await screen.findByRole("note");
		expect(note).toHaveTextContent(
			`Tomada por Agente de pruebas hasta las ${clock(until)}`,
		);
		await expectNoA11yViolations();
	});

	it("names the day when a short claim crosses midnight", async () => {
		at(23, 50);
		const until = Date.now() + 30 * 60_000;
		await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({ number: 1, title: "Reservada", claim: claim(until) }),
				],
			},
		});
		const day = new Intl.DateTimeFormat("es", {
			day: "numeric",
			month: "short",
		}).format(new Date(until));
		expect(await screen.findByRole("note")).toHaveTextContent(
			new RegExp(`hasta el ${day.replace(".", "\\.")}.*${clock(until)}`),
		);
	});

	it("does not show a claim that already ran out", async () => {
		await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Reservada",
						claim: claim(Date.now() - 1000),
					}),
				],
			},
		});
		await screen.findByRole("heading", { level: 1, name: "Reservada" });
		expect(screen.queryByText(/Tomada por/)).not.toBeInTheDocument();
	});

	it("is not shown when nobody holds the task", async () => {
		await renderApp("/w/acme/t/PUL-1", {
			db: { tasks: [makeTask({ number: 1, title: "Libre" })] },
		});
		await screen.findByRole("heading", { level: 1, name: "Libre" });
		await waitFor(() =>
			expect(screen.queryByText(/Tomada por/)).not.toBeInTheDocument(),
		);
	});

	it("takes the notice away when the claim runs out, with no other change on the page", async () => {
		await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Reservada",
						claim: claim(Date.now() + 1500),
					}),
				],
			},
		});
		expect(await screen.findByText(/Tomada por/)).toBeInTheDocument();
		await waitFor(
			() => expect(screen.queryByText(/Tomada por/)).not.toBeInTheDocument(),
			{ timeout: 4000 },
		);
	});

	it("names the day when the claim does not end today", async () => {
		const until = Date.now() + 26 * 3_600_000;
		await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({ number: 1, title: "Reservada", claim: claim(until) }),
				],
			},
		});
		const day = new Intl.DateTimeFormat("es", {
			day: "numeric",
			month: "short",
		}).format(new Date(until));
		expect(await screen.findByRole("note")).toHaveTextContent(
			new RegExp(`hasta el ${day.replace(".", "\\.")}.*${clock(until)}`),
		);
	});
});
