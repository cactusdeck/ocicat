import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { makeInstance } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

describe("first-run setup", () => {
	const fresh = {
		instance: makeInstance({ setupDone: false }),
		session: null,
		users: [],
		workspaces: [],
		members: {},
		passwords: {},
	};

	it("sends every route to /setup until setup is done", async () => {
		const { path } = await renderApp("/w/acme/settings/members", { db: fresh });
		expect(
			await screen.findByRole("heading", {
				name: "Te damos la bienvenida a Pulso",
			}),
		).toBeInTheDocument();
		expect(path()).toBe("/setup");
	});

	it("sends the five fields and lands in the new workspace", async () => {
		const { db, user, path } = await renderApp("/setup", { db: fresh });
		await user.type(
			await screen.findByLabelText(/Nombre de la instalación/),
			"Estudio Sol",
		);
		await user.type(
			screen.getByLabelText(/Nombre del primer espacio/),
			"Mi Espacio",
		);
		await user.type(screen.getByLabelText(/Tu nombre/), "Lola Ríos");
		await user.type(
			screen.getByLabelText(/Correo electrónico/),
			"lola@example.com",
		);
		await user.type(screen.getByLabelText(/Contraseña/), "una-clave-larga-1");
		await user.click(screen.getByRole("button", { name: "Crear y entrar" }));
		await waitFor(() => expect(path()).toBe("/w/mi-espacio"));
		expect(db.calls.find((c) => c.path === "/setup")?.body).toEqual({
			instanceName: "Estudio Sol",
			workspaceName: "Mi Espacio",
			name: "Lola Ríos",
			email: "lola@example.com",
			password: "una-clave-larga-1",
			locale: "es",
		});
		expect(
			await screen.findByRole("heading", { level: 1, name: "Mi Espacio" }),
		).toBeInTheDocument();
	});

	it("validates before sending and focuses the first problem", async () => {
		const { db, user } = await renderApp("/setup", { db: fresh });
		await user.click(
			await screen.findByRole("button", { name: "Crear y entrar" }),
		);
		expect(screen.getAllByText("Este campo es obligatorio")).toHaveLength(5);
		expect(screen.getByLabelText(/Nombre de la instalación/)).toHaveFocus();
		await user.type(screen.getByLabelText(/Correo electrónico/), "nope");
		await user.type(screen.getByLabelText(/Contraseña/), "corta");
		await user.click(screen.getByRole("button", { name: "Crear y entrar" }));
		expect(screen.getByText("Escribe un correo válido")).toBeInTheDocument();
		expect(screen.getByText("Usa al menos 10 caracteres")).toBeInTheDocument();
		expect(db.calls).toHaveLength(0);
	});

	it("attaches a server validation error to its field", async () => {
		const { user } = await renderApp("/setup", {
			db: {
				...fresh,
				failures: {
					"POST /setup": {
						status: 422,
						code: "validation",
						message: "Ese correo no es válido para este servidor",
						details: { field: "email" },
					},
				},
			},
		});
		await user.type(
			await screen.findByLabelText(/Nombre de la instalación/),
			"A",
		);
		await user.type(screen.getByLabelText(/Nombre del primer espacio/), "B");
		await user.type(screen.getByLabelText(/Tu nombre/), "C");
		await user.type(
			screen.getByLabelText(/Correo electrónico/),
			"c@example.com",
		);
		await user.type(screen.getByLabelText(/Contraseña/), "una-clave-larga-1");
		await user.click(screen.getByRole("button", { name: "Crear y entrar" }));
		const field = await screen.findByLabelText(/Correo electrónico/);
		await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
		expect(
			screen.getByText("Ese correo no es válido para este servidor"),
		).toBeInTheDocument();
	});

	it("is accessible", async () => {
		await renderApp("/setup", { db: fresh });
		await screen.findByRole("heading", { level: 1 });
		await expectNoA11yViolations();
	});
});

describe("sign in", () => {
	const out = { session: null };

	it("sends a signed-out visitor to /login with the page they wanted", async () => {
		const { path } = await renderApp("/w/acme/settings/members?x=1", {
			db: out,
		});
		await screen.findByRole("heading", { name: "Inicia sesión" });
		expect(path()).toBe("/login?next=%2Fw%2Facme%2Fsettings%2Fmembers%3Fx%3D1");
	});

	it("shows the wrong-credentials message in an alert and keeps the form", async () => {
		const { user } = await renderApp("/login", { db: out });
		await user.type(
			await screen.findByLabelText(/Correo electrónico/),
			"ana@example.com",
		);
		await user.type(screen.getByLabelText(/Contraseña/), "equivocada");
		await user.click(screen.getByRole("button", { name: "Entrar" }));
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("Correo o contraseña incorrectos");
		expect(screen.getByLabelText(/Correo electrónico/)).toHaveValue(
			"ana@example.com",
		);
	});

	it("shows other server messages as they arrive", async () => {
		const { user } = await renderApp("/login", {
			db: {
				...out,
				failures: {
					"POST /auth/login": {
						status: 403,
						code: "forbidden",
						message: "Esta cuenta está desactivada",
					},
				},
			},
		});
		await user.type(
			await screen.findByLabelText(/Correo electrónico/),
			"ana@example.com",
		);
		await user.type(screen.getByLabelText(/Contraseña/), "x");
		await user.click(screen.getByRole("button", { name: "Entrar" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Esta cuenta está desactivada",
		);
	});

	it("shows the translated rate-limit text", async () => {
		const { user } = await renderApp("/login", {
			db: {
				...out,
				failures: {
					"POST /auth/login": {
						status: 429,
						code: "rate_limited",
						message:
							"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					},
				},
			},
		});
		await user.type(
			await screen.findByLabelText(/Correo electrónico/),
			"ana@example.com",
		);
		await user.type(screen.getByLabelText(/Contraseña/), "x");
		await user.click(screen.getByRole("button", { name: "Entrar" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Espera unos minutos",
		);
	});

	it("signs in and goes to the requested internal page", async () => {
		const { user, path } = await renderApp(
			"/login?next=%2Fw%2Facme%2Fsettings%2Fteams",
			{ db: out },
		);
		await user.type(
			await screen.findByLabelText(/Correo electrónico/),
			"ANA@example.com",
		);
		await user.type(screen.getByLabelText(/Contraseña/), "correct-horse-1");
		await user.click(screen.getByRole("button", { name: "Entrar" }));
		await waitFor(() => expect(path()).toBe("/w/acme/settings/teams"));
	});

	it("returns to the server's OAuth authorize step with a full page load", async () => {
		const assign = vi.fn();
		const real = window.location;
		vi.stubGlobal("location", {
			origin: real.origin,
			pathname: real.pathname,
			search: real.search,
			hash: real.hash,
			href: real.href,
			assign,
		});
		try {
			const next =
				"/oauth/authorize?client_id=c1&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb";
			const { user, path } = await renderApp(
				`/login?next=${encodeURIComponent(next)}`,
				{ db: out },
			);
			await user.type(
				await screen.findByLabelText(/Correo electrónico/),
				"ana@example.com",
			);
			await user.type(screen.getByLabelText(/Contraseña/), "correct-horse-1");
			await user.click(screen.getByRole("button", { name: "Entrar" }));
			await waitFor(() => expect(assign).toHaveBeenCalledWith(next));
			expect(path()).not.toBe("/oauth/authorize");
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("ignores a next that leaves the site", async () => {
		const { user, path } = await renderApp("/login?next=%2F%2Fevil.example", {
			db: out,
		});
		await user.type(
			await screen.findByLabelText(/Correo electrónico/),
			"ana@example.com",
		);
		await user.type(screen.getByLabelText(/Contraseña/), "correct-horse-1");
		await user.click(screen.getByRole("button", { name: "Entrar" }));
		await waitFor(() => expect(path()).toBe("/w/acme"));
	});

	it("paints a provider button only when the server offers it", async () => {
		await renderApp("/login?next=%2Fw%2Facme", {
			db: {
				...out,
				instance: makeInstance({
					auth: { password: true, google: true, github: false, methods: [] },
				}),
			},
		});
		const google = await screen.findByRole("link", { name: /Google/ });
		expect(google).toHaveAttribute(
			"href",
			"/api/v1/auth/oauth/google/start?next=%2Fw%2Facme&locale=es",
		);
		expect(
			screen.queryByRole("link", { name: /GitHub/ }),
		).not.toBeInTheDocument();
	});

	it("paints no provider button when none is configured", async () => {
		await renderApp("/login", { db: out });
		await screen.findByRole("heading", { name: "Inicia sesión" });
		expect(
			screen.queryByRole("link", { name: /Google|GitHub/ }),
		).not.toBeInTheDocument();
	});

	const sso = {
		id: "sso",
		label: { es: "Entrar con la empresa", en: "Sign in with the company" },
		href: "/api/v1/ext/sample/login/start",
	};
	const withMethod = (google = false) => ({
		...out,
		instance: makeInstance({
			auth: { password: true, google, github: false, methods: [sso] },
		}),
	});

	it("paints the extension's method in Spanish, with the providers' query", async () => {
		await renderApp("/login?next=%2Fw%2Facme", {
			locale: "es",
			db: withMethod(),
		});
		const link = await screen.findByRole("link", {
			name: "Entrar con la empresa",
		});
		expect(link).toHaveAttribute(
			"href",
			"/api/v1/ext/sample/login/start?next=%2Fw%2Facme&locale=es",
		);
		expect(screen.getByText("o con tu correo")).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("paints it in English", async () => {
		await renderApp("/login", { locale: "en", db: withMethod(true) });
		expect(
			await screen.findByRole("link", { name: "Sign in with the company" }),
		).toHaveAttribute("href", "/api/v1/ext/sample/login/start?locale=en");
		expect(screen.getByRole("link", { name: /Google/ })).toBeInTheDocument();
	});

	it("paints nothing with no method, Google or GitHub", async () => {
		await renderApp("/login", { db: out });
		await screen.findByRole("heading", { name: "Inicia sesión" });
		expect(screen.queryByText("o con tu correo")).not.toBeInTheDocument();
	});

	it("explains a failed provider sign-in", async () => {
		await renderApp("/login?error=conflict", { db: out });
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"otro método de entrada",
		);
	});

	it("is accessible, with and without providers", async () => {
		await renderApp("/login", {
			db: {
				...out,
				instance: makeInstance({
					auth: { password: true, google: true, github: true, methods: [] },
				}),
			},
		});
		await screen.findByRole("link", { name: /GitHub/ });
		await expectNoA11yViolations();
	});
});

describe("password reset", () => {
	const out = { session: null };

	it("without mail it says who to ask instead of showing a form", async () => {
		await renderApp("/reset", { db: out });
		expect(
			await screen.findByText(
				/Pide un enlace nuevo a quien administra tu Pulso/,
			),
		).toBeInTheDocument();
		expect(
			screen.queryByLabelText(/Correo electrónico/),
		).not.toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("with mail it asks for the address and confirms without revealing anything", async () => {
		const { user, db } = await renderApp("/reset", {
			db: { ...out, instance: makeInstance({ mail: true }) },
		});
		await user.type(
			await screen.findByLabelText(/Correo electrónico/),
			"nadie@example.com",
		);
		await user.click(screen.getByRole("button", { name: "Enviar enlace" }));
		expect(
			await screen.findByRole("heading", { name: "Revisa tu correo" }),
		).toBeInTheDocument();
		expect(db.calls[0]).toMatchObject({
			path: "/auth/password-reset/request",
			body: { email: "nadie@example.com" },
		});
	});

	it("sets a new password from the link", async () => {
		const { user, db } = await renderApp("/reset/abc", { db: out });
		await user.type(
			await screen.findByLabelText(/Contraseña nueva/),
			"una-clave-larga-1",
		);
		await user.type(
			screen.getByLabelText(/Repite la contraseña/),
			"otra-distinta-123",
		);
		await user.click(
			screen.getByRole("button", { name: "Guardar contraseña" }),
		);
		expect(
			screen.getByText("Las contraseñas no coinciden"),
		).toBeInTheDocument();
		await user.clear(screen.getByLabelText(/Repite la contraseña/));
		await user.type(
			screen.getByLabelText(/Repite la contraseña/),
			"una-clave-larga-1",
		);
		await user.click(
			screen.getByRole("button", { name: "Guardar contraseña" }),
		);
		expect(
			await screen.findByRole("heading", { name: "Contraseña cambiada" }),
		).toBeInTheDocument();
		expect(db.calls.at(-1)?.body).toEqual({
			token: "abc",
			password: "una-clave-larga-1",
		});
	});

	it("says so when the link is dead", async () => {
		const { user } = await renderApp("/reset/dead", { db: out });
		await user.type(
			await screen.findByLabelText(/Contraseña nueva/),
			"una-clave-larga-1",
		);
		await user.type(
			screen.getByLabelText(/Repite la contraseña/),
			"una-clave-larga-1",
		);
		await user.click(
			screen.getByRole("button", { name: "Guardar contraseña" }),
		);
		expect(
			await screen.findByRole("heading", { name: "Este enlace ya no sirve" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "Pedir otro enlace" }),
		).toHaveAttribute("href", "/reset");
	});
});

describe("invitation page", () => {
	const out = { session: null };
	const base = {
		workspaceName: "Acme",
		inviterName: "Ana Pérez",
		role: "member" as const,
	};

	it("lets a new person create an account (email shown, not editable)", async () => {
		const { user, path, db } = await renderApp("/invite/tok", {
			db: {
				...out,
				previews: {
					tok: { ...base, email: "nuevo@example.com", accountExists: false },
				},
			},
		});
		expect(
			await screen.findByRole("heading", { name: "Te invitaron a Acme" }),
		).toBeInTheDocument();
		expect(
			screen.getByText("Ana Pérez te invita como Miembro."),
		).toBeInTheDocument();
		expect(screen.getByLabelText(/Correo electrónico/)).toHaveValue(
			"nuevo@example.com",
		);
		expect(screen.getByLabelText(/Correo electrónico/)).toHaveAttribute(
			"readonly",
		);
		await user.type(screen.getByLabelText(/Tu nombre/), "Nora Gil");
		await user.type(screen.getByLabelText(/Contraseña/), "una-clave-larga-1");
		await user.click(
			screen.getByRole("button", { name: "Crear cuenta y unirme" }),
		);
		await waitFor(() => expect(path()).toBe("/w/acme"));
		expect(db.calls.at(-1)?.body).toEqual({
			name: "Nora Gil",
			password: "una-clave-larga-1",
			locale: "es",
		});
	});

	it("asks for the email on an open link", async () => {
		const { user, db } = await renderApp("/invite/tok", {
			db: {
				...out,
				previews: { tok: { ...base, email: null, accountExists: false } },
			},
		});
		const email = await screen.findByLabelText(/Correo electrónico/);
		expect(email).not.toHaveAttribute("readonly");
		await user.type(email, "libre@example.com");
		await user.type(screen.getByLabelText(/Tu nombre/), "Lia");
		await user.type(screen.getByLabelText(/Contraseña/), "una-clave-larga-1");
		await user.click(
			screen.getByRole("button", { name: "Crear cuenta y unirme" }),
		);
		await waitFor(() =>
			expect(db.calls.at(-1)?.body).toMatchObject({
				email: "libre@example.com",
			}),
		);
	});

	it("lets a signed-in person join with one click", async () => {
		const { user, path } = await renderApp("/invite/tok", {
			db: {
				previews: {
					tok: { ...base, email: "ana@example.com", accountExists: true },
				},
			},
		});
		await user.click(await screen.findByRole("button", { name: "Unirme" }));
		await waitFor(() => expect(path()).toMatch(/^\/w\//));
	});

	it("asks an existing account to sign in first", async () => {
		await renderApp("/invite/tok", {
			db: {
				...out,
				previews: {
					tok: { ...base, email: "ana@example.com", accountExists: true },
				},
			},
		});
		const link = await screen.findByRole("link", {
			name: "Inicia sesión para aceptar",
		});
		expect(link).toHaveAttribute("href", "/login?next=%2Finvite%2Ftok");
	});

	it("offers the provider with the invitation attached", async () => {
		await renderApp("/invite/tok", {
			db: {
				...out,
				instance: makeInstance({
					auth: { password: true, google: true, github: false, methods: [] },
				}),
				previews: { tok: { ...base, email: null, accountExists: false } },
			},
		});
		expect(await screen.findByRole("link", { name: /Google/ })).toHaveAttribute(
			"href",
			"/api/v1/auth/oauth/google/start?invite=tok&locale=es",
		);
	});

	it("offers the extension's method with the invitation attached", async () => {
		await renderApp("/invite/tok", {
			db: {
				...out,
				instance: makeInstance({
					auth: {
						password: true,
						google: false,
						github: false,
						methods: [
							{
								id: "sso",
								label: { es: "Empresa", en: "Company" },
								href: "/api/v1/ext/sample/login/start",
							},
						],
					},
				}),
				previews: { tok: { ...base, email: null, accountExists: false } },
			},
		});
		expect(
			await screen.findByRole("link", { name: "Empresa" }),
		).toHaveAttribute(
			"href",
			"/api/v1/ext/sample/login/start?invite=tok&locale=es",
		);
	});

	it("says clearly when the link is dead", async () => {
		await renderApp("/invite/gone", {
			db: { ...out, previews: { gone: "expired" } },
		});
		expect(
			await screen.findByRole("heading", {
				name: "Esta invitación ya no sirve",
			}),
		).toBeInTheDocument();
		expect(screen.getByText(/Pide a quien te invitó/)).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("is accessible in every live case", async () => {
		const { view } = await renderApp("/invite/tok", {
			db: {
				...out,
				previews: {
					tok: { ...base, email: "x@example.com", accountExists: false },
				},
			},
		});
		await screen.findByRole("button", { name: "Crear cuenta y unirme" });
		await expectNoA11yViolations();
		view.unmount();
		await renderApp("/invite/tok", {
			db: {
				...out,
				previews: {
					tok: { ...base, email: "x@example.com", accountExists: true },
				},
			},
		});
		await within(document.body).findByRole("link", {
			name: "Inicia sesión para aceptar",
		});
		await expectNoA11yViolations();
	});
});
