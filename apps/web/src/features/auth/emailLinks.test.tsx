import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const unverified = makeUser({ emailVerified: false });
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const posts = (
	db: { calls: { method: string; path: string; body: unknown }[] },
	path: string,
) => db.calls.filter((c) => c.method === "POST" && c.path === path);

describe("/verify-email/:token", () => {
	it("confirms on opening, once, and offers the notification settings", async () => {
		const { db } = await renderApp("/verify-email/tok-1", {
			db: {
				users: [unverified, beto],
				session: null,
				verifyTokens: { "tok-1": "u1" },
			},
		});
		expect(
			await screen.findByRole("heading", { name: "Correo verificado" }),
		).toBeInTheDocument();
		expect(posts(db, "/auth/verify-email")).toEqual([
			{ method: "POST", path: "/auth/verify-email", body: { token: "tok-1" } },
		]);
		expect(db.users.find((u) => u.id === "u1")?.emailVerified).toBe(true);
		expect(db.verifyTokens).toEqual({});
		expect(
			screen.getByRole("link", { name: "Elegir mis avisos" }),
		).toHaveAttribute("href", "/settings/profile#notifications");
		await expectNoA11yViolations();
	});

	it("a used, expired or invented link gets one generic answer", async () => {
		const { db } = await renderApp("/verify-email/nope", {
			db: { users: [unverified, beto], session: null },
		});
		expect(
			await screen.findByRole("heading", { name: "Este enlace ya no sirve" }),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"El enlace no es válido o venció. Pide otro desde tu perfil.",
			),
		).toBeInTheDocument();
		expect(screen.queryByText(/ana@example.com|Ana/)).toBeNull();
		expect(
			screen.getByRole("link", { name: "Ir a mi perfil" }),
		).toHaveAttribute("href", "/settings/profile");
		expect(db.users.find((u) => u.id === "u1")?.emailVerified).toBe(false);
		await expectNoA11yViolations();
	});

	it("too many tries: says so and lets them retry", async () => {
		const { user, db } = await renderApp("/verify-email/tok-1", {
			db: {
				users: [unverified, beto],
				verifyTokens: { "tok-1": "u1" },
				failures: {
					"POST /auth/verify-email": {
						status: 429,
						code: "rate_limited",
						message:
							"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					},
				},
			},
		});
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Demasiados intentos. Espera unos minutos y vuelve a probar.",
		);
		db.failures = {};
		await user.click(screen.getByRole("button", { name: "Reintentar" }));
		expect(
			await screen.findByRole("heading", { name: "Correo verificado" }),
		).toBeInTheDocument();
	});
});

describe("/unsubscribe/:token", () => {
	it("opening the page turns nothing off; the button does, and says what", async () => {
		const { user, db } = await renderApp("/unsubscribe/tok-2", {
			db: {
				session: null,
				unsubscribeTokens: {
					"tok-2": { userId: "u1", what: ["mention", "assigned"] },
				},
			},
		});
		const button = await screen.findByRole("button", {
			name: "Dejar de recibirlos",
		});
		expect(
			screen.getByRole("heading", { name: "Dejar de recibir estos correos" }),
		).toBeInTheDocument();
		await expectNoA11yViolations();
		expect(posts(db, "/unsubscribe/tok-2")).toEqual([]);
		button.focus();
		await user.keyboard("{Enter}");
		expect(
			await screen.findByText("Ya no te enviaremos correos de:"),
		).toBeInTheDocument();
		const items = screen.getAllByRole("listitem").map((li) => li.textContent);
		expect(items).toEqual(["Menciones", "Asignaciones"]);
		expect(posts(db, "/unsubscribe/tok-2")).toHaveLength(1);
		expect(db.notifyPrefs.u1?.email).toMatchObject({
			mention: false,
			assigned: false,
		});
		expect(
			screen.getByRole("link", { name: "Elegir mis avisos" }),
		).toHaveAttribute("href", "/settings/profile#notifications");
		await expectNoA11yViolations();
	});

	it("a digest link names the digest", async () => {
		const { user, db } = await renderApp("/unsubscribe/tok-3", {
			db: {
				session: null,
				notifyPrefs: {
					u1: {
						email: {
							mention: true,
							assigned: true,
							comment: false,
							status: false,
							created: false,
						},
						digest: { enabled: true, hour: 9 },
					},
				},
				unsubscribeTokens: { "tok-3": { userId: "u1", what: "digest" } },
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Dejar de recibirlos" }),
		);
		expect(
			await screen.findByText("Ya no te enviaremos el resumen diario."),
		).toBeInTheDocument();
		expect(db.notifyPrefs.u1?.digest).toEqual({ enabled: false, hour: 9 });
	});

	it("a used or invented link gets one generic answer and still leads to the settings", async () => {
		const { user, db } = await renderApp("/unsubscribe/used", {
			db: { session: null },
		});
		await user.click(
			await screen.findByRole("button", { name: "Dejar de recibirlos" }),
		);
		expect(
			await screen.findByRole("heading", { name: "Este enlace ya no sirve" }),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"El enlace no es válido o ya se usó. Puedes elegir qué correos recibes en tus avisos.",
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "Elegir mis avisos" }),
		).toHaveAttribute("href", "/settings/profile#notifications");
		expect(db.notifyPrefs).toEqual({});
	});

	it("too many tries: the reason, and the button stays", async () => {
		const { user } = await renderApp("/unsubscribe/tok-2", {
			db: {
				session: null,
				failures: {
					"POST /unsubscribe/tok-2": {
						status: 429,
						code: "rate_limited",
						message:
							"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					},
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Dejar de recibirlos" }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Demasiados intentos. Espera unos minutos y vuelve a probar.",
		);
		expect(
			screen.getByRole("button", { name: "Dejar de recibirlos" }),
		).toBeEnabled();
	});

	it("in English", async () => {
		const { user } = await renderApp("/unsubscribe/tok-2", {
			locale: "en",
			db: {
				session: null,
				unsubscribeTokens: { "tok-2": { userId: "u1", what: ["comment"] } },
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Stop receiving them" }),
		);
		await waitFor(() =>
			expect(
				screen.getAllByRole("listitem").map((li) => li.textContent),
			).toEqual(["Comments"]),
		);
	});
});
