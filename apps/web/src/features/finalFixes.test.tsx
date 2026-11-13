import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeInstance,
	makeMember,
	makeTeam,
	makeUser,
	makeWorkspace,
} from "../testing/fixtures";
import { renderApp } from "../testing/render";

/** The JSON body of the first recorded call whose path satisfies `match`. */
function bodyOf(
	db: { calls: { path: string; body: unknown }[] },
	match: (path: string) => boolean,
): Record<string, unknown> {
	const call = db.calls.find((c) => match(c.path));
	return (call?.body ?? {}) as Record<string, unknown>;
}

const ana = makeUser();
const gus = makeUser({
	id: "u3",
	name: "Gus Invitado",
	email: "gus@example.com",
});
const asGuest = {
	session: "u3",
	users: [ana, gus],
	members: { w1: [makeMember(ana, "admin"), makeMember(gus, "guest")] },
};

describe("a guest in Settings", () => {
	it("only sees the profile tab and never an error box", async () => {
		const { path, db } = await renderApp("/w/acme/settings/members", {
			db: asGuest,
		});
		await screen.findByRole("heading", { level: 1, name: "Ajustes" });
		await waitFor(() => expect(path()).toBe("/settings/profile"));
		const nav = screen.getByRole("navigation", {
			name: "Secciones de ajustes",
		});
		expect(within(nav).getAllByRole("link")).toHaveLength(1);
		expect(
			within(nav).getByRole("link", { name: "Perfil" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		// Driven by the role the web already has, not by a 403.
		expect(db.reads.filter((r) => r.endsWith("/members"))).toEqual([]);
	});

	it("is sent to the profile from every workspace-only settings route", async () => {
		for (const route of ["teams", "workspace", "invitations"]) {
			const { path, view } = await renderApp(`/w/acme/settings/${route}`, {
				db: asGuest,
			});
			await waitFor(() => expect(path()).toBe("/settings/profile"));
			view.unmount();
		}
	});

	it("opens the profile from the sidebar's Ajustes link", async () => {
		await renderApp("/w/acme", { db: asGuest });
		const link = await screen.findByRole("link", { name: "Ajustes" });
		expect(link).toHaveAttribute("href", "/settings/profile");
	});

	it("keeps Members and Teams for a plain member", async () => {
		const beto = makeUser({ id: "u2", name: "Beto Ruiz" });
		await renderApp("/w/acme/settings/members", {
			db: {
				session: "u2",
				users: [ana, beto],
				members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
			},
		});
		const nav = await screen.findByRole("navigation", {
			name: "Secciones de ajustes",
		});
		expect(within(nav).getByRole("link", { name: "Miembros" })).toBeVisible();
		expect(within(nav).getByRole("link", { name: "Equipos" })).toBeVisible();
	});
});

describe("the invitation dialog and the Guest role", () => {
	async function openDialog(teams = [makeTeam()]) {
		const ctx = await renderApp("/w/acme/settings/invitations", {
			db: { teams: { w1: teams } },
		});
		await ctx.user.click(
			await screen.findByRole("button", { name: "Invitar" }),
		);
		const dialog = await screen.findByRole("dialog");
		return { ...ctx, dialog };
	}
	async function pickRole(
		ctx: Awaited<ReturnType<typeof openDialog>>,
		name: string,
	) {
		await ctx.user.click(
			within(ctx.dialog).getByRole("combobox", { name: /Rol/ }),
		);
		await ctx.user.click(await screen.findByRole("option", { name }));
	}

	it("disables the team picker with an explanation for Guest", async () => {
		const ctx = await openDialog();
		await pickRole(ctx, "Invitado");
		expect(
			within(ctx.dialog).getByRole("checkbox", { name: "Diseño" }),
		).toBeDisabled();
		expect(
			within(ctx.dialog).getByText(
				/Las personas invitadas no pueden estar en equipos/,
			),
		).toBeInTheDocument();
	});

	it("clears the chosen teams when the role changes to Guest", async () => {
		const ctx = await openDialog();
		await ctx.user.click(
			within(ctx.dialog).getByRole("checkbox", { name: "Diseño" }),
		);
		await pickRole(ctx, "Invitado");
		await ctx.user.click(
			within(ctx.dialog).getByRole("button", { name: "Crear invitación" }),
		);
		// The email is empty: validation stops it. Use the link tab instead.
		await ctx.user.click(
			within(ctx.dialog).getByRole("tab", { name: "Por enlace" }),
		);
		await ctx.user.click(
			within(ctx.dialog).getByRole("button", { name: "Crear enlace" }),
		);
		await within(ctx.dialog).findByDisplayValue(/\/invite\/tok-/);
		expect(ctx.db.calls.at(-1)?.body).toEqual({ role: "guest", teamIds: [] });
	});

	it("lets teams come back when the role is no longer Guest", async () => {
		const ctx = await openDialog();
		await pickRole(ctx, "Invitado");
		await pickRole(ctx, "Miembro");
		const box = within(ctx.dialog).getByRole("checkbox", { name: "Diseño" });
		expect(box).toBeEnabled();
		expect(box).not.toBeChecked();
	});

	it("the fake server refuses guest + teams with the real 422", async () => {
		const ctx = await openDialog();
		const res = await fetch("/api/v1/workspaces/acme/invitations", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ role: "guest", teamIds: ["t1"] }),
		});
		expect(res.status).toBe(422);
		const body = (await res.json()) as {
			error: { code: string; details: { field: string } };
		};
		expect(body.error.code).toBe("validation");
		expect(body.error.details.field).toBe("teamIds");
		expect(ctx.db.invitations).toHaveLength(0);
	});
});

describe("a person with no password", () => {
	it("is told how to get one instead of seeing a form that cannot work", async () => {
		const sofi = makeUser({ id: "u4", name: "Sofi", hasPassword: false });
		await renderApp("/settings/profile", {
			db: {
				session: "u4",
				users: [ana, sofi],
				members: { w1: [makeMember(ana, "admin"), makeMember(sofi, "member")] },
			},
		});
		await screen.findByLabelText(/Tu nombre/);
		expect(
			screen.queryByLabelText(/Contraseña actual/),
		).not.toBeInTheDocument();
		expect(screen.getByText(/Entras con Google o GitHub/)).toBeInTheDocument();
	});
});

describe("setup needs the link from the server console", () => {
	const fresh = {
		instance: makeInstance({ setupDone: false, setupTokenRequired: true }),
		session: null,
		users: [],
		workspaces: [],
		members: {},
		passwords: {},
	};

	it("without a token in the address it explains where to find the link", async () => {
		await renderApp("/setup", { db: fresh });
		expect(
			await screen.findByRole("heading", {
				name: "Falta el enlace de configuración",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByText(/consola o en los registros del servidor/),
		).toBeInTheDocument();
		expect(
			screen.queryByLabelText(/Nombre de la instalación/),
		).not.toBeInTheDocument();
	});

	it("says the same in English", async () => {
		await renderApp("/setup", { db: fresh, locale: "en" });
		expect(
			await screen.findByRole("heading", { name: "The setup link is missing" }),
		).toBeInTheDocument();
		expect(
			screen.getByText(/console or logs of the server/),
		).toBeInTheDocument();
	});

	it("with the token in the address it shows the form and sends the token", async () => {
		const { db, user, path } = await renderApp("/setup?token=setup-secret", {
			db: fresh,
		});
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
		expect(bodyOf(db, (p) => p === "/setup").setupToken).toBe("setup-secret");
	});

	it("a wrong token ends on the same explanation", async () => {
		const { user } = await renderApp("/setup?token=nope", { db: fresh });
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
		expect(
			await screen.findByRole("heading", {
				name: "Falta el enlace de configuración",
			}),
		).toBeInTheDocument();
	});

	it("needs no token when the server says none is required", async () => {
		await renderApp("/setup", {
			db: { ...fresh, instance: makeInstance({ setupDone: false }) },
		});
		expect(
			await screen.findByLabelText(/Nombre de la instalación/),
		).toBeInTheDocument();
	});
});

describe("the screen's language travels with the new account", () => {
	const fresh = {
		instance: makeInstance({ setupDone: false }),
		session: null,
		users: [],
		workspaces: [],
		members: {},
		passwords: {},
	};

	it("setup sends the current locale", async () => {
		const { db, user } = await renderApp("/setup", { db: fresh, locale: "en" });
		await user.type(
			await screen.findByLabelText(/Installation name/),
			"Sun Studio",
		);
		await user.type(screen.getByLabelText(/First workspace name/), "My Space");
		await user.type(screen.getByLabelText(/Your name/), "Lola Rios");
		await user.type(screen.getByLabelText(/Email/), "lola@example.com");
		await user.type(screen.getByLabelText(/^Password/), "una-clave-larga-1");
		await user.click(
			screen.getByRole("button", { name: "Create and sign in" }),
		);
		await waitFor(() =>
			expect(bodyOf(db, (p) => p === "/setup").locale).toBe("en"),
		);
		expect(document.documentElement.lang).toBe("en");
	});

	it("accepting an invitation sends it, and the provider links carry it", async () => {
		const preview = {
			workspaceName: "Acme",
			inviterName: "Ana",
			email: null,
			role: "member" as const,
			accountExists: false,
		};
		const { db, user } = await renderApp("/invite/tok", {
			locale: "en",
			db: {
				session: null,
				previews: { tok: preview },
				instance: makeInstance({
					auth: { password: true, google: true, github: false },
				}),
			},
		});
		expect(await screen.findByRole("link", { name: /Google/ })).toHaveAttribute(
			"href",
			"/api/v1/auth/oauth/google/start?invite=tok&locale=en",
		);
		await user.type(screen.getByLabelText(/Email/), "nora@example.com");
		await user.type(screen.getByLabelText(/Your name/), "Nora");
		await user.type(screen.getByLabelText(/^Password/), "una-clave-larga-1");
		await user.click(screen.getByRole("button", { name: /Create account/ }));
		await waitFor(() =>
			expect(bodyOf(db, (p) => p.endsWith("/accept")).locale).toBe("en"),
		);
	});
});

describe("navigation details", () => {
	it("a mistyped workspace address stays not-found after visiting a real one", async () => {
		const { go, path } = await renderApp("/w/acme");
		await screen.findByRole("heading", { level: 1, name: "Acme" });
		await go("/w/typo");
		expect(
			await screen.findByRole("heading", {
				name: /No encontramos|no existe|no está/i,
			}),
		).toBeInTheDocument();
		expect(path()).toBe("/w/typo");
	});

	it("still follows a rename of the workspace seen", async () => {
		const { user, path } = await renderApp("/w/acme/settings/workspace");
		const slug = await screen.findByLabelText(/Dirección/);
		await user.clear(slug);
		await user.type(slug, "acme-labs");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(path()).toBe("/w/acme-labs/settings/workspace"));
	});

	it("/ does not swap the empty state for a spinner on a background refetch", async () => {
		await renderApp("/", {
			db: { workspaces: [makeWorkspace()], members: {} },
		});
		await screen.findByRole("heading", { level: 1 });
		let flashed = false;
		const watch = new MutationObserver(() => {
			if (!document.querySelector("h1")) flashed = true;
		});
		watch.observe(document.body, { childList: true, subtree: true });
		await act(async () => {
			Object.defineProperty(document, "visibilityState", {
				value: "visible",
				configurable: true,
			});
			document.dispatchEvent(new Event("visibilitychange"));
			window.dispatchEvent(new Event("focus"));
			await new Promise((r) => setTimeout(r, 150));
		});
		watch.disconnect();
		expect(flashed).toBe(false);
	});
});
