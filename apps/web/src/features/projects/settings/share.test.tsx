import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMember, makeUser } from "../../../testing/fixtures";
import type { FakeDb } from "../../../testing/handlers";
import {
	type FakePublicLink,
	makePublicToken,
} from "../../../testing/publicHandlers";
import { expectNoA11yViolations, renderApp } from "../../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const gus = makeUser({ id: "u3", name: "Gus Soto", email: "gus@example.com" });
const people = {
	users: [ana, beto, gus],
	members: {
		w1: [
			makeMember(ana, "admin"),
			makeMember(beto, "member"),
			makeMember(gus, "guest"),
		],
	},
	passwords: { u1: "a", u2: "b", u3: "c" },
};
const asMember = { ...people, session: "u2" };
const asGuest = { ...people, session: "u3", guestGrants: ["p1"] };

const PAGE = "/w/acme/p/PUL/settings/share";
/** Where the page shows the link: the read-only field of `CopyLink`. */
const field = (name = "Enlace público") =>
	screen.findByRole("textbox", { name });
const settingsNav = () =>
	screen.findByRole("navigation", { name: "Ajustes del proyecto" });
const live = (db: FakeDb) => db.publicLinks.filter((l) => !l.revokedAt);
const link = (over: Partial<FakePublicLink> = {}): FakePublicLink => ({
	id: "pl1",
	projectId: "p1",
	token: makePublicToken(),
	createdAt: 1_700_000_000_000,
	createdBy: "u1",
	revokedAt: null,
	...over,
});
/** The page's address for a token, as the field shows it (only compared, never printed). */
const urlOf = (token: string) => `${window.location.origin}/public/${token}`;

describe("Ajustes → Compartir: who sees it", () => {
	it("a workspace admin has a Compartir tab that opens the page", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/settings");
		await user.click(
			within(await settingsNav()).getByRole("link", { name: "Compartir" }),
		);
		expect(path()).toBe(PAGE);
		expect(
			await screen.findByRole("heading", { level: 2, name: "Compartir" }),
		).toBeInTheDocument();
	});

	it("a member without the permission sees no tab, and the address says not found without asking", async () => {
		const { db, go } = await renderApp("/w/acme/p/PUL/settings/fields", {
			db: asMember,
		});
		const nav = await settingsNav();
		await within(nav).findByRole("link", { name: "Campos" });
		expect(
			within(nav).queryByRole("link", { name: "Compartir" }),
		).not.toBeInTheDocument();
		await go(PAGE);
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "No encontramos esa página",
			}),
		).toBeInTheDocument();
		expect(db.reads.some((r) => r.endsWith("/public-link"))).toBe(false);
	});

	it("a guest sees no tab either", async () => {
		await renderApp("/w/acme/p/PUL/settings/fields", { db: asGuest });
		const nav = await settingsNav();
		await within(nav).findByRole("link", { name: "Campos" });
		expect(
			within(nav).queryByRole("link", { name: "Compartir" }),
		).not.toBeInTheDocument();
	});

	it("a member a module's policy lets share has the tab and the page", async () => {
		await renderApp(PAGE, { db: { ...asMember, shareGrants: ["u2"] } });
		expect(
			await screen.findByRole("button", { name: "Crear enlace" }),
		).toBeInTheDocument();
		expect(
			within(await settingsNav()).getByRole("link", { name: "Compartir" }),
		).toBeInTheDocument();
	});

	it("when the server says no (403) the page says not found", async () => {
		await renderApp(PAGE, {
			db: {
				failures: {
					"GET /projects/p1/public-link": {
						status: 403,
						code: "forbidden",
						message: "No tienes permiso para hacer eso",
					},
				},
			},
		});
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "No encontramos esa página",
			}),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Crear enlace" }),
		).not.toBeInTheDocument();
	});
});

describe("Ajustes → Compartir: the link", () => {
	it("without a link there is only «Crear enlace»; making one shows it once, ready to copy", async () => {
		const { user, db } = await renderApp(PAGE);
		const create = await screen.findByRole("button", { name: "Crear enlace" });
		expect(
			screen.queryByRole("button", { name: "Cambiar enlace" }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Desactivar" }),
		).not.toBeInTheDocument();
		await expectNoA11yViolations();

		await user.click(create);

		const made = live(db);
		expect(made).toHaveLength(1);
		expect(await field()).toHaveValue(urlOf(made[0]?.token ?? ""));
		expect(screen.getByRole("button", { name: "Copiar" })).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Cambiar enlace" }),
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Desactivar" })).toBeEnabled();
		const fresh = screen.getByRole("status", { name: "Enlace listo" });
		expect(fresh).toHaveTextContent(
			"Cualquiera que tenga este enlace verá el tablero sin iniciar sesión",
		);
		expect(fresh).toHaveFocus();
		expect(
			screen.queryByRole("button", { name: "Crear enlace" }),
		).not.toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("with a link: its address, «Copiar», «Cambiar enlace», «Desactivar» and who made it", async () => {
		const saved = link();
		await renderApp(PAGE, { db: { publicLinks: [saved] } });
		expect(await field()).toHaveValue(urlOf(saved.token));
		expect(screen.getByRole("button", { name: "Copiar" })).toBeInTheDocument();
		expect(screen.getByText(/Creado el .* por Ana Pérez/)).toBeInTheDocument();
		// Shown once, when it is made: coming back to the page has no "ready" notice.
		expect(
			screen.queryByRole("status", { name: "Enlace listo" }),
		).not.toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("«Cambiar enlace» asks first, says the current one stops working, and puts a new one in its place", async () => {
		const saved = link();
		const { user, db } = await renderApp(PAGE, {
			db: { publicLinks: [saved] },
		});
		const change = await screen.findByRole("button", {
			name: "Cambiar enlace",
		});
		await user.click(change);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cambiar el enlace?",
		});
		expect(dialog).toHaveTextContent("El enlace actual dejará de funcionar");
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(change).toHaveFocus());
		expect(db.calls.filter((c) => c.method === "POST")).toHaveLength(0);

		await user.click(change);
		await user.click(
			within(
				await screen.findByRole("dialog", { name: "¿Cambiar el enlace?" }),
			).getByRole("button", { name: "Cambiar enlace" }),
		);
		await waitFor(() => expect(saved.revokedAt).not.toBeNull());
		const now = live(db)[0];
		expect(now?.token).not.toBe(saved.token);
		await waitFor(async () =>
			expect(await field()).toHaveValue(urlOf(now?.token ?? "")),
		);
		expect(
			screen.getByRole("status", { name: "Enlace listo" }),
		).toHaveTextContent("El anterior ya no funciona");
	});

	it("«Desactivar» asks first and then leaves only «Crear enlace»", async () => {
		const saved = link();
		const { user, db } = await renderApp(PAGE, {
			db: { publicLinks: [saved] },
		});
		await user.click(await screen.findByRole("button", { name: "Desactivar" }));
		const dialog = await screen.findByRole("dialog", {
			name: "¿Desactivar el enlace?",
		});
		expect(dialog).toHaveTextContent(
			"El tablero dejará de verse con este enlace",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Desactivar" }),
		);
		expect(
			await screen.findByRole("button", { name: "Crear enlace" }),
		).toBeInTheDocument();
		expect(live(db)).toHaveLength(0);
		expect(
			db.calls.filter(
				(c) => c.method === "DELETE" && c.path === "/projects/p1/public-link",
			),
		).toHaveLength(1);
		expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
	});

	it("a live link whose address cannot be shown says so and can still be changed or turned off", async () => {
		await renderApp(PAGE, {
			db: { publicLinks: [link({ unreadable: true })] },
		});
		expect(
			await screen.findByText(
				"Este enlace está activo pero no se puede mostrar; cámbialo o desactívalo.",
			),
		).toBeInTheDocument();
		expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Cambiar enlace" }),
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Desactivar" })).toBeEnabled();
	});

	it("a failed load says so with a retry", async () => {
		await renderApp(PAGE, {
			db: {
				failures: {
					"GET /projects/p1/public-link": {
						status: 500,
						code: "internal",
						message: "x",
					},
				},
			},
		});
		expect(
			await screen.findByText(
				"No pudimos cargar el enlace público.",
				{},
				{ timeout: 8000 },
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Reintentar" }),
		).toBeInTheDocument();
	}, 15_000);

	it("speaks English", async () => {
		const { user } = await renderApp(PAGE, {
			locale: "en",
			db: { ...people, users: [{ ...ana, locale: "en" }, beto, gus] },
		});
		await user.click(
			await screen.findByRole("button", { name: "Create link" }),
		);
		expect(await field("Public link")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Change link" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Turn off" }),
		).toBeInTheDocument();
		expect(
			within(
				screen.getByRole("navigation", { name: "Project settings" }),
			).getByRole("link", { name: "Share" }),
		).toBeInTheDocument();
	});
});
