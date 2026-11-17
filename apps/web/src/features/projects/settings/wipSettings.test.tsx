import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeStatuses } from "../../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../../testing/render";

const open = (limit: number | null = null) =>
	renderApp("/w/acme/p/PUL/settings/statuses", {
		db: {
			statuses: [
				...makeStatuses("p1").map((s) =>
					s.id === "p1-s2" ? { ...s, wipLimit: limit } : s,
				),
				...makeStatuses("p2"),
			],
		},
	});
const limitOf = (n: string) =>
	screen.findByRole("spinbutton", { name: `Límite de ${n}` });
const patches = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "PATCH");

describe("WIP limit in Ajustes > Estados", () => {
	it("has a number box per status, empty when there is no limit, and passes axe", async () => {
		await open(4);
		expect(await limitOf("En curso")).toHaveValue(4);
		expect(await limitOf("Por hacer")).toHaveValue(null);
		await expectNoA11yViolations();
	});

	it("sets the limit with Enter and sends only wipLimit", async () => {
		const { user, db } = await open();
		const input = await limitOf("En curso");
		await user.type(input, "5{Enter}");
		await waitFor(() =>
			expect(patches(db).at(-1)).toMatchObject({
				path: "/statuses/p1-s2",
				body: { wipLimit: 5 },
			}),
		);
		expect(db.statuses.find((s) => s.id === "p1-s2")?.wipLimit).toBe(5);
	});

	it("removes the limit when the box is emptied (null)", async () => {
		const { user, db } = await open(3);
		const input = await limitOf("En curso");
		await user.clear(input);
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(patches(db).at(-1)?.body).toEqual({ wipLimit: null }),
		);
	});

	it("sends nothing when the value did not change", async () => {
		const { user, db } = await open(3);
		const input = await limitOf("En curso");
		await user.click(input);
		await user.tab();
		expect(patches(db)).toEqual([]);
	});

	it.each(["0", "1000", "2.5", "-1"])(
		"refuses %s in the client and sends nothing",
		async (value) => {
			const { user, db } = await open(3);
			const input = await limitOf("En curso");
			await user.clear(input);
			await user.type(input, `${value}{Enter}`);
			expect(await screen.findByRole("alert")).toHaveTextContent(
				"El límite debe ser un número entero de 1 a 999",
			);
			expect(patches(db)).toEqual([]);
			expect(input).toHaveValue(Number(value));
		},
	);

	it("shows the server's refusal and puts the old value back", async () => {
		const { user, db } = await open(3);
		db.failures["PATCH /statuses/p1-s2"] = {
			status: 422,
			code: "validation",
			message: "Valor no válido en «wipLimit»",
		};
		const input = await limitOf("En curso");
		await user.clear(input);
		await user.type(input, "7{Enter}");
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Valor no válido en «wipLimit»",
		);
		// The box is drawn again with the saved value.
		await waitFor(async () => expect(await limitOf("En curso")).toHaveValue(3));
	});
});
