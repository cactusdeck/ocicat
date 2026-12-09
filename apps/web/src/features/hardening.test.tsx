import { act, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { makeMember, makeTeam, makeUser } from "../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../testing/render";
import { server } from "../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

describe("sign out", () => {
	it("stays signed in and says so when the request fails", async () => {
		const { user, path, db } = await renderApp("/w/acme", {
			db: {
				failures: {
					"POST /auth/logout": {
						status: 500,
						code: "internal",
						message: "The session could not be closed",
					},
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Menú de Ana Perez" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Cerrar sesión" }),
		);
		expect(
			await screen.findByText("The session could not be closed"),
		).toBeInTheDocument();
		expect(path()).toBe("/w/acme");
		expect(db.session).toBe("u1");
		// The page is a lazy chunk: on a busy machine it may not have painted yet.
		expect(
			await screen.findByRole("heading", { level: 1, name: "Acme" }),
		).toBeInTheDocument();
	});
});

describe("a different person never sees the previous person's cache", () => {
	it("refetches after the session ended and someone else signs in", async () => {
		const { db, user } = await renderApp("/w/acme/settings/members");
		await screen.findByText("Beto Ruiz");
		const reads = () => db.reads.filter((r) => r.endsWith("/members")).length;
		expect(reads()).toBe(1);
		db.session = null;
		await user.click(
			screen.getByRole("combobox", { name: "Rol de Beto Ruiz" }),
		);
		await user.click(await screen.findByRole("option", { name: "Invitado" }));
		await screen.findByRole("heading", { name: "Inicia sesión" });
		await user.type(
			screen.getByLabelText(/Correo electrónico/),
			"beto@example.com",
		);
		await user.type(screen.getByLabelText(/Contraseña/), "correct-horse-2");
		await user.click(screen.getByRole("button", { name: "Entrar" }));
		// `next` brings them straight back to the members page.
		await screen.findByText("Ana Perez");
		expect(reads()).toBe(2);
	});
});

describe("renaming the workspace address", () => {
	it("never shows the not-found page and remembers the new address", async () => {
		const { user, path } = await renderApp("/w/acme/settings/workspace");
		const slug = await screen.findByLabelText(/Dirección/);
		let flashed = false;
		// The settings heading must be on screen the whole time: not-found (or its loading
		// fallback) would replace the page for a moment if the address and the session disagreed.
		const watch = new MutationObserver(() => {
			if (document.querySelector("main h1")?.textContent !== "Ajustes") {
				flashed = true;
			}
		});
		await user.clear(slug);
		await user.type(slug, "acme-labs");
		watch.observe(document.body, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(path()).toBe("/w/acme-labs/settings/workspace"));
		await screen.findByRole("heading", { level: 1, name: "Ajustes" });
		await act(async () => {
			await new Promise((r) => setTimeout(r, 100));
		});
		watch.disconnect();
		expect(flashed).toBe(false);
		expect(localStorage.getItem("ocicat.workspace")).toBe("acme-labs");
	});
});

describe("team people dialog", () => {
	it("disables each person independently while their change is saving", async () => {
		const { user, db } = await renderApp("/w/acme/settings/teams", {
			db: { latency: 200, teams: { w1: [makeTeam()] } },
		});
		await user.click(
			await screen.findByRole("button", { name: "Acciones del equipo Design" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Añadir o quitar personas" }),
		);
		const dialog = await screen.findByRole("dialog");
		const boxAna = within(dialog).getByRole("checkbox", { name: /Ana Perez/ });
		const boxBeto = within(dialog).getByRole("checkbox", { name: /Beto Ruiz/ });
		await user.click(boxAna);
		await user.click(boxBeto);
		expect(boxAna).toBeDisabled();
		expect(boxBeto).toBeDisabled();
		await waitFor(() => expect(boxAna).toBeEnabled());
		await waitFor(() => expect(boxBeto).toBeEnabled());
		expect(boxAna).toBeChecked();
		expect(boxBeto).toBeChecked();
		expect(db.teams.w1?.[0]?.memberIds.sort()).toEqual(["u1", "u2"]);
	});
});

describe("mobile drawer", () => {
	it("moves focus in on open, and back to the menu button on Escape", async () => {
		const { user } = await renderApp("/w/acme");
		const button = await screen.findByRole("button", { name: "Abrir el menú" });
		await user.click(button);
		expect(button).toHaveAttribute("aria-expanded", "true");
		await waitFor(() =>
			expect(
				document.querySelector("#sidebar")?.contains(document.activeElement),
			).toBe(true),
		);
		await user.keyboard("{Escape}");
		expect(button).toHaveAttribute("aria-expanded", "false");
		await waitFor(() => expect(button).toHaveFocus());
	});
});

describe("accessible names", () => {
	it("names the empty team cells and keeps the dash out of the reading", async () => {
		await renderApp("/w/acme/settings/members");
		await screen.findByText("Beto Ruiz");
		expect(screen.getAllByRole("img", { name: "Sin equipos" })).toHaveLength(2);
		await expectNoA11yViolations();
	});

	it("gives the icon-only sidebar controls names and native tooltips", async () => {
		await renderApp("/w/acme");
		expect(await screen.findByRole("link", { name: "Inicio" })).toHaveAttribute(
			"title",
			"Inicio",
		);
		expect(screen.getByRole("link", { name: "Ajustes" })).toHaveAttribute(
			"title",
			"Ajustes",
		);
		expect(
			screen.getByRole("button", { name: /Espacio: Acme/ }),
		).toHaveAttribute("title", "Acme");
		expect(
			screen.getByRole("button", { name: "Menú de Ana Perez" }),
		).toHaveAttribute("title", "Ana Perez");
	});

	it("lets password managers know whose password it is", async () => {
		await renderApp("/settings/profile");
		await screen.findByLabelText(/Contraseña actual/);
		const username = document.querySelector<HTMLInputElement>(
			'input[autocomplete="username"]',
		);
		expect(username).toHaveValue("ana@example.com");
		expect(username).toHaveAttribute("readonly");
		expect(screen.getByLabelText(/Contraseña actual/)).toHaveAttribute(
			"autocomplete",
			"current-password",
		);
		expect(screen.getByLabelText(/^Contraseña nueva/)).toHaveAttribute(
			"autocomplete",
			"new-password",
		);
		await expectNoA11yViolations();
	});
});

describe("request paths", () => {
	it("encode every segment, so an odd address cannot cut or redirect the request", async () => {
		const seen: string[] = [];
		const onStart = ({ request }: { request: Request }) =>
			seen.push(new URL(request.url).pathname);
		server.events.on("request:start", onStart);
		await renderApp("/w/odd/settings/members", {
			db: {
				workspaces: [{ id: "w#9", slug: "odd", name: "Odd", createdAt: 1 }],
				members: { "w#9": [makeMember(ana, "admin")] },
			},
		});
		await waitFor(() => expect(seen.join(" ")).toContain("/members"));
		server.events.removeListener("request:start", onStart);
		expect(seen).toContain("/api/v1/workspaces/w%239/members");
	});
});

describe("response checks in development and tests", () => {
	it("a login response that is not a user is an error, not a signed-in state", async () => {
		const { user, path } = await renderApp("/login", { db: { session: null } });
		server.use(
			http.post("/api/v1/auth/login", () =>
				HttpResponse.json({ nonsense: true }),
			),
		);
		await user.type(
			await screen.findByLabelText(/Correo electrónico/),
			"ana@example.com",
		);
		await user.type(screen.getByLabelText(/Contraseña/), "correct-horse-1");
		await user.click(screen.getByRole("button", { name: "Entrar" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Algo salió mal",
		);
		expect(path()).toBe("/login");
	});

	it("an invitation response without a link is an error", async () => {
		const { user } = await renderApp("/w/acme/settings/invitations");
		server.use(
			http.post("/api/v1/workspaces/:ws/invitations", () =>
				HttpResponse.json(
					{ invitation: { id: "x" }, emailed: false },
					{ status: 201 },
				),
			),
		);
		await user.click(await screen.findByRole("button", { name: "Invitar" }));
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByLabelText(/Correo electrónico/),
			"nora@example.com",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear invitación" }),
		);
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"Algo salió mal",
		);
	});

	it("a renamed team response that is not a team is an error", async () => {
		const { user } = await renderApp("/w/acme/settings/teams", {
			db: { teams: { w1: [makeTeam()] } },
		});
		server.use(
			http.patch("/api/v1/teams/:id", () =>
				HttpResponse.json({ nonsense: true }),
			),
		);
		await user.click(
			await screen.findByRole("button", { name: "Acciones del equipo Design" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Renombrar" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Renombrar equipo",
		});
		const input = within(dialog).getByLabelText(/Nombre del equipo/);
		await user.clear(input);
		await user.type(input, "Design UX");
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"Algo salió mal",
		);
	});

	it("a password-reset link response without a url is an error", async () => {
		const { user } = await renderApp("/w/acme/settings/members", {
			db: {
				members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
			},
		});
		server.use(
			http.post("/api/v1/workspaces/:ws/members/:id/password-reset", () =>
				HttpResponse.json({}, { status: 201 }),
			),
		);
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Beto Ruiz" }),
		);
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Crear enlace para cambiar contraseña",
			}),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear enlace" }),
		);
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"Algo salió mal",
		);
	});
});
