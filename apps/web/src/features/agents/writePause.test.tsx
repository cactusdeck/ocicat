import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMember, makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

// Settings → Agents & MCP tells a workspace's admins that its token writes are
// paused (the extension that controls them is missing) and lets them resume.

const PAGE = "/w/acme/settings/agents";
const NOTICE = /Las escrituras con token están en pausa/;

describe("token writes paused", () => {
	it("is not mentioned when nothing is paused", async () => {
		await renderApp(PAGE);
		await screen.findByRole("textbox", { name: "Dirección del MCP" });
		expect(screen.queryByText(NOTICE)).toBeNull();
		expect(screen.queryByRole("button", { name: "Reanudar" })).toBeNull();
	});

	it("an admin sees the notice and Resume; it deletes the pause and the notice goes", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: { writePauses: ["w1"] },
		});
		expect(await screen.findByText(NOTICE)).toBeInTheDocument();
		await expectNoA11yViolations();
		// A named section; only the text is a live region, never the button.
		const notice = screen.getByRole("region", {
			name: "Escrituras con token en pausa",
		});
		const live = within(notice).getByRole("status");
		expect(live).toHaveTextContent(NOTICE);
		expect(within(live).queryByRole("button")).toBeNull();
		// Resuming asks first, and says what happens.
		await user.click(within(notice).getByRole("button", { name: "Reanudar" }));
		const dialog = await screen.findByRole("dialog", {
			name: "¿Reanudar las escrituras con token?",
		});
		expect(dialog).toHaveTextContent(
			/vuelven a escribir al momento, sin el control de la extensión que falta/,
		);
		expect(db.calls.some((c) => c.method === "DELETE")).toBe(false);
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		expect(db.calls.some((c) => c.method === "DELETE")).toBe(false);
		expect(screen.getByText(NOTICE)).toBeInTheDocument();
		await user.click(within(notice).getByRole("button", { name: "Reanudar" }));
		await user.click(
			within(
				await screen.findByRole("dialog", {
					name: "¿Reanudar las escrituras con token?",
				}),
			).getByRole("button", { name: "Reanudar" }),
		);
		await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
		expect(db.calls.at(-1)).toMatchObject({
			method: "DELETE",
			path: "/workspaces/w1/token-write-guard",
		});
		expect(db.writePauses).toEqual([]);
		expect(
			await screen.findByText("Escrituras con token reanudadas"),
		).toBeInTheDocument();
	});

	it("shows the server's refusal and keeps the notice", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: { writePauses: ["w1"] },
		});
		db.failures["DELETE /workspaces/w1/token-write-guard"] = {
			status: 409,
			code: "conflict",
			message:
				"La extensión que puso la pausa está activa: cámbialo en sus ajustes",
		};
		await user.click(await screen.findByRole("button", { name: "Reanudar" }));
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Reanudar" }));
		expect(
			await within(dialog).findByText(
				"La extensión que puso la pausa está activa: cámbialo en sus ajustes",
			),
		).toBeInTheDocument();
		expect(screen.getByText(NOTICE)).toBeInTheDocument();
	});

	it("a member sees neither the notice nor the button", async () => {
		const ana = makeUser();
		const beto = makeUser({ id: "u2", name: "Beto", email: "b@x.com" });
		await renderApp(PAGE, {
			db: {
				session: "u2",
				writePauses: ["w1"],
				members: {
					w1: [makeMember(ana, "admin"), makeMember(beto, "member")],
				},
			},
		});
		await screen.findByRole("textbox", { name: "Dirección del MCP" });
		expect(screen.queryByText(NOTICE)).toBeNull();
		expect(screen.queryByRole("button", { name: "Reanudar" })).toBeNull();
	});

	it("an installation admin who is a plain member of the workspace sees it too", async () => {
		const ana = makeUser();
		const beto = makeUser({
			id: "u2",
			name: "Beto",
			email: "b@x.com",
			isInstanceAdmin: true,
		});
		await renderApp(PAGE, {
			db: {
				session: "u2",
				users: [ana, beto],
				writePauses: ["w1"],
				members: {
					w1: [makeMember(ana, "admin"), makeMember(beto, "member")],
				},
			},
		});
		expect(await screen.findByText(NOTICE)).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Reanudar" }),
		).toBeInTheDocument();
	});

	it("speaks English too", async () => {
		const ana = makeUser();
		const beto = makeUser({ id: "u2", name: "Beto", email: "b@x.com" });
		await renderApp(PAGE, {
			db: { writePauses: ["w1"], users: [{ ...ana, locale: "en" }, beto] },
			locale: "en",
		});
		expect(
			await screen.findByText(/Token writes are paused in this workspace/),
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Resume" })).toBeInTheDocument();
	});
});
