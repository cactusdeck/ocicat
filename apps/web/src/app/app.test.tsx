import { screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { activateLocale } from "../i18n";
import { renderApp } from "../testing/render";

beforeAll(() => activateLocale("es"));

describe("AppRoutes", () => {
	it("sends / to the first workspace when none was visited", async () => {
		const { path } = await renderApp("/");
		expect(
			await screen.findByRole("heading", { level: 1, name: "Acme" }),
		).toBeInTheDocument();
		expect(path()).toBe("/w/acme");
	});

	it("sends / to the last visited workspace", async () => {
		localStorage.setItem("ocicat.workspace", "beta");
		const { path } = await renderApp("/", {
			db: {
				workspaces: [
					{ id: "w1", slug: "acme", name: "Acme", createdAt: 1 },
					{ id: "w2", slug: "beta", name: "Beta", createdAt: 1 },
				],
				members: {
					w1: [
						{
							user: { id: "u1" } as never,
							role: "admin",
							teamIds: [],
							joinedAt: 1,
						},
					],
					w2: [
						{
							user: { id: "u1" } as never,
							role: "member",
							teamIds: [],
							joinedAt: 1,
						},
					],
				},
			},
		});
		expect(
			await screen.findByRole("heading", { level: 1, name: "Beta" }),
		).toBeInTheDocument();
		expect(path()).toBe("/w/beta");
	});

	it("exposes the UI gallery in development", async () => {
		await renderApp("/dev/ui");
		expect(
			await screen.findByRole("heading", { name: "UI primitives" }),
		).toBeInTheDocument();
	});
});
