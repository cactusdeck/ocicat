import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMember, makeUser } from "../../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../../testing/render";

const PAGE = "/w/acme/p/PUL/settings/agents";

describe("agent instructions (project settings)", () => {
	it("shows what is stored and saves the new text", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: { agentInstructions: { p1: "Responde en español." } },
		});
		const box = await screen.findByRole("textbox", { name: "Instrucciones" });
		expect(box).toHaveValue("Responde en español.");
		await user.clear(box);
		await user.type(box, "Usa PUL- en los commits.");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(db.agentInstructions.p1).toBe("Usa PUL- en los commits."),
		);
		expect(
			await screen.findByText("Instrucciones guardadas"),
		).toBeInTheDocument();
		expect(db.calls.at(-1)).toMatchObject({
			method: "PATCH",
			path: "/projects/p1/agent-instructions",
			body: { agentInstructions: "Usa PUL- en los commits." },
		});
	});

	it("blocks more than 20,000 characters before sending", async () => {
		const { user, db } = await renderApp(PAGE);
		const box = await screen.findByRole("textbox", { name: "Instrucciones" });
		await user.click(box);
		await user.paste("a".repeat(20_001));
		expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
		expect(screen.getAllByText(/20\.000/).length).toBeGreaterThan(0);
		expect(db.calls.filter((c) => c.method === "PATCH")).toEqual([]);
	});

	it("shows the server's refusal", async () => {
		const { user, db } = await renderApp(PAGE);
		db.failures["PATCH /projects/p1/agent-instructions"] = {
			status: 403,
			code: "forbidden",
			message: "No tienes permiso para hacer eso",
		};
		const box = await screen.findByRole("textbox", { name: "Instrucciones" });
		await user.type(box, "Hola");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		expect(
			await screen.findByText("No tienes permiso para hacer eso"),
		).toBeInTheDocument();
	});

	it("has no axe violations", async () => {
		await renderApp(PAGE);
		await screen.findByRole("textbox", { name: "Instrucciones" });
		await expectNoA11yViolations();
	});

	it("a guest does not get project settings at all", async () => {
		const ana = makeUser();
		const gus = makeUser({ id: "u3", name: "Gus", email: "g@x.com" });
		const { path } = await renderApp(PAGE, {
			db: {
				session: "u3",
				users: [ana, gus],
				members: { w1: [makeMember(ana, "admin"), makeMember(gus, "guest")] },
				guestGrants: ["p1"],
			},
		});
		await waitFor(() => expect(path()).not.toBe(PAGE));
	});
});
