import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMember, makeUser } from "../../testing/fixtures";
import { renderApp } from "../../testing/render";

describe("Settings → Workspace: delete through MCP", () => {
	it("is off by default and turns on at once", async () => {
		const { user, db } = await renderApp("/w/acme/settings/workspace");
		const box = await screen.findByRole("checkbox", {
			name: /Permitir borrar tareas por MCP/,
		});
		expect(box).not.toBeChecked();
		await user.click(box);
		await waitFor(() => expect(db.workspaces[0]?.mcpAllowDelete).toBe(true));
		expect(db.calls.at(-1)?.body).toEqual({ mcpAllowDelete: true });
		await waitFor(() =>
			expect(
				screen.getByRole("checkbox", {
					name: /Permitir borrar tareas por MCP/,
				}),
			).toBeChecked(),
		);
	});

	it("shows the server's refusal and stays off", async () => {
		const { user, db } = await renderApp("/w/acme/settings/workspace");
		db.failures["PATCH /workspaces/w1"] = {
			status: 403,
			code: "forbidden",
			message: "You do not have permission for that",
		};
		await user.click(
			await screen.findByRole("checkbox", {
				name: /Permitir borrar tareas por MCP/,
			}),
		);
		expect(
			await screen.findByText("You do not have permission for that"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("checkbox", { name: /Permitir borrar tareas por MCP/ }),
		).not.toBeChecked();
	});

	it("a plain member never reaches the page", async () => {
		const ana = makeUser();
		const beto = makeUser({ id: "u2", name: "Beto", email: "b@x.com" });
		const { path } = await renderApp("/w/acme/settings/workspace", {
			db: {
				session: "u2",
				members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
			},
		});
		await waitFor(() => expect(path()).toBe("/w/acme/settings/members"));
	});
});
