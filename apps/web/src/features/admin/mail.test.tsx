import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeInstance, makeUser } from "../../testing/fixtures";
import { type FakeMail, makeFakeMail } from "../../testing/mailHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser({ isInstanceAdmin: true });
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

const SAVED: FakeMail["saved"] = {
	host: "smtp.mycompany.com",
	port: 587,
	security: "starttls",
	username: "ocicat",
	password: "saved-password",
	fromAddress: "no-reply@mycompany.com",
	fromName: "Acme",
};

const ENV: FakeMail["env"] = {
	host: "mail.env.com",
	port: 465,
	security: "tls",
	username: "envuser",
	hasPassword: true,
	fromAddress: "no-reply@env.com",
	fromName: "Ocicat",
};

/** Ana runs the installation; `mail` is what the fake server has configured. */
const open = (mail: Partial<FakeMail> = {}, locale?: "en") =>
	renderApp("/admin/mail", {
		db: {
			users: [locale ? { ...ana, locale } : ana, beto],
			mail: makeFakeMail(mail),
			instance: makeInstance({
				mail: mail.env != null || mail.saved != null,
			}),
		},
		...(locale ? { locale } : {}),
	});

const form = () => screen.findByRole("form", { name: "Servidor de correo" });
const box = (name: string | RegExp) => screen.getByRole("textbox", { name });
const passwordBox = () => screen.getByLabelText("Contraseña");
const saveButton = () => screen.getByRole("button", { name: "Guardar" });
/** The test mail's outcome: success in a status region, failure as an alert. */
const outcome = async (role: "status" | "alert", text: string | RegExp) => {
	const found = await screen.findByText(text);
	expect(found.closest(`[role="${role}"]`)).not.toBeNull();
	return found;
};
const puts = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "PUT" && c.path === "/admin/mail");

describe("who sees the mail settings", () => {
	it("an installation admin has a Correo tab", async () => {
		const { user, path } = await renderApp("/admin/people", {
			db: { users: [ana, beto] },
		});
		const nav = await screen.findByRole("navigation", {
			name: "Secciones de administración",
		});
		await user.click(within(nav).getByRole("link", { name: "Correo" }));
		expect(path()).toBe("/admin/mail");
		expect(await form()).toBeInTheDocument();
	});

	it("anyone else gets the not-found page and nothing is read", async () => {
		const { db } = await renderApp("/admin/mail", {
			db: { users: [{ ...ana, isInstanceAdmin: false }, beto] },
		});
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("link", { name: "Correo" })).toBeNull();
		expect(db.reads).not.toContain("/admin/mail");
	});
});

describe("saving the settings", () => {
	it("without mail: says so, checks the fields before sending, then saves and InstanceDTO.mail follows", async () => {
		const { user, db } = await open();
		await form();
		expect(
			screen.getByText(/Este Ocicat todavía no envía correos/),
		).toBeInTheDocument();
		// Nothing to test or remove yet.
		expect(
			screen.queryByRole("button", { name: "Enviar correo de prueba" }),
		).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Quitar configuración" }),
		).toBeNull();

		await user.type(box("Servidor"), "smtp://smtp.mycompany.com");
		await user.clear(box("Puerto"));
		await user.type(box("Puerto"), "70000");
		await user.click(saveButton());
		expect(
			await screen.findByText(
				"Escribe solo el nombre del servidor, sin «smtp://» ni el puerto",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText("Escribe un número entre 1 y 65535"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Este campo es obligatorio", { exact: false }),
		).toBeInTheDocument();
		expect(box("Servidor")).toHaveFocus();
		expect(puts(db)).toEqual([]);

		await user.clear(box("Servidor"));
		await user.type(box("Servidor"), "smtp.mycompany.com");
		await user.clear(box("Puerto"));
		await user.type(box("Puerto"), "465");
		await user.click(screen.getByRole("combobox", { name: "Seguridad" }));
		await user.click(await screen.findByRole("option", { name: /^TLS/ }));
		await user.type(box("Usuario"), "ocicat");
		await user.type(passwordBox(), "s3creta");
		await user.type(box("Dirección del remitente"), "no-reply@mycompany.com");
		const instanceReads = db.reads.filter((r) => r === "/instance").length;
		await user.click(saveButton());

		expect(await screen.findByText("Guardado")).toBeInTheDocument();
		expect(puts(db).at(-1)).toMatchObject({
			body: {
				host: "smtp.mycompany.com",
				port: 465,
				security: "tls",
				username: "ocicat",
				password: "s3creta",
				fromAddress: "no-reply@mycompany.com",
				fromName: null,
			},
		});
		await waitFor(() =>
			expect(db.reads.filter((r) => r === "/instance").length).toBe(
				instanceReads + 1,
			),
		);
		expect(db.instance.mail).toBe(true);
		// The password field is empty again and says one is saved; the test and the removal appear.
		expect(passwordBox()).toHaveValue("");
		expect(screen.getByText(/Hay una contraseña guardada/)).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Enviar correo de prueba" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Quitar configuración" }),
		).toBeInTheDocument();
	});

	it("an empty password keeps the saved one; 'Quitar contraseña' removes it explicitly", async () => {
		const { user, db } = await open({ saved: SAVED });
		await form();
		expect(box("Servidor")).toHaveValue("smtp.mycompany.com");
		expect(box("Puerto")).toHaveValue("587");
		expect(passwordBox()).toHaveValue("");
		expect(saveButton()).toBeDisabled();

		await user.clear(box("Puerto"));
		await user.type(box("Puerto"), "2525");
		await user.click(saveButton());
		await screen.findByText("Guardado");
		const kept = puts(db).at(-1)?.body as Record<string, unknown>;
		expect(kept.port).toBe(2525);
		expect("password" in kept).toBe(false);
		expect(db.mail.saved?.password).toBe("saved-password");

		await user.click(
			screen.getByRole("checkbox", { name: /Quitar contraseña/ }),
		);
		expect(passwordBox()).toBeDisabled();
		await user.click(saveButton());
		await waitFor(() =>
			expect(puts(db).at(-1)).toMatchObject({ body: { password: null } }),
		);
		await waitFor(() => expect(db.mail.saved?.password).toBeNull());
		expect(
			screen.queryByRole("checkbox", { name: /Quitar contraseña/ }),
		).toBeNull();
	});

	it("shows the server's field error at its field", async () => {
		const { user } = await renderApp("/admin/mail", {
			db: {
				users: [ana, beto],
				mail: makeFakeMail({ saved: SAVED }),
				instance: makeInstance({ mail: true }),
				failures: {
					"PUT /admin/mail": {
						status: 422,
						code: "validation",
						message: "Valor no válido en «fromAddress»: dirección rechazada",
						details: { field: "fromAddress" },
					},
				},
			},
		});
		await form();
		await user.type(box("Nombre del remitente"), " Support");
		await user.click(saveButton());
		expect(
			await screen.findByText(
				"Valor no válido en «fromAddress»: dirección rechazada",
			),
		).toBeInTheDocument();
		expect(box("Dirección del remitente")).toHaveFocus();
	});

	it("removing the configuration asks first; on yes focus goes to the heading with a notice", async () => {
		const { user, db } = await open({ saved: SAVED });
		await form();
		const remove = screen.getByRole("button", {
			name: "Quitar configuración",
		});
		await user.click(remove);
		let dialog = await screen.findByRole("dialog", {
			name: "¿Quitar la configuración del correo?",
		});
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(remove).toHaveFocus();
		expect(puts(db)).toEqual([]);

		await user.click(remove);
		dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Quitar configuración" }),
		);
		expect(
			await screen.findByText("Se quitó la configuración del correo"),
		).toBeInTheDocument();
		expect(puts(db).at(-1)).toMatchObject({ body: { clear: true } });
		await waitFor(() =>
			expect(
				screen.getByRole("heading", { level: 1, name: "Administración" }),
			).toHaveFocus(),
		);
		expect(db.instance.mail).toBe(false);
		expect(box("Servidor")).toHaveValue("");
		expect(
			screen.getByText(/Este Ocicat todavía no envía correos/),
		).toBeInTheDocument();
	});
});

describe("the test mail", () => {
	it("says it was sent", async () => {
		const { user, db } = await open({ saved: SAVED });
		await form();
		await user.click(
			screen.getByRole("button", { name: "Enviar correo de prueba" }),
		);
		await outcome(
			"status",
			/^Enviamos un correo de prueba a ana@example\.com\./,
		);
		expect(db.calls).toContainEqual({
			method: "POST",
			path: "/admin/mail/test",
			body: {},
		});
	});

	it("shows the server's error as it arrives", async () => {
		const { user } = await open({
			saved: SAVED,
			test: { ok: false, error: "Invalid login: 535 Authentication failed" },
		});
		await form();
		await user.click(
			screen.getByRole("button", { name: "Enviar correo de prueba" }),
		);
		await outcome(
			"alert",
			"No se pudo enviar el correo de prueba: Invalid login: 535 Authentication failed",
		);
	});

	it("says when there were too many tries", async () => {
		const { user } = await open({ saved: SAVED, testHits: 5 });
		await form();
		await user.click(
			screen.getByRole("button", { name: "Enviar correo de prueba" }),
		);
		await outcome("alert", /^Demasiados intentos/);
	});
});

describe("set by the environment", () => {
	it("shows the environment's values read only, never a password, and still offers the test", async () => {
		const { user, db } = await open({ env: ENV, saved: SAVED });
		expect(
			await screen.findByRole("heading", {
				name: "Configurado por el entorno",
			}),
		).toBeInTheDocument();
		expect(screen.getByText(/OCICAT_SMTP_URL/)).toBeInTheDocument();
		const main = screen.getByRole("main");
		expect(within(main).queryByRole("form")).toBeNull();
		expect(within(main).queryByRole("textbox")).toBeNull();
		expect(screen.queryByLabelText("Contraseña")).toBeNull();
		expect(screen.queryByText("Contraseña")).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Quitar configuración" }),
		).toBeNull();
		const facts = screen.getByRole("region", {
			name: "Configurado por el entorno",
		});
		for (const value of [
			"mail.env.com",
			"465",
			"TLS (normalmente el puerto 465)",
			"envuser",
			"Ocicat <no-reply@env.com>",
		])
			expect(within(facts).getByText(value)).toBeInTheDocument();
		// The saved settings underneath are not shown: the environment wins.
		expect(screen.queryByText("smtp.mycompany.com")).toBeNull();

		await user.click(
			screen.getByRole("button", { name: "Enviar correo de prueba" }),
		);
		await outcome("status", /^Enviamos un correo de prueba/);
		expect(puts(db)).toEqual([]);
	});
});

describe("keyboard and accessibility", () => {
	it("works from the keyboard: the form saves with Enter", async () => {
		const { user, db } = await open({ saved: SAVED });
		await form();
		await user.clear(box("Nombre del remitente"));
		await user.type(box("Nombre del remitente"), "Support{Enter}");
		await screen.findByText("Guardado");
		expect(puts(db).at(-1)).toMatchObject({ body: { fromName: "Support" } });
		// Saving keeps the keyboard in the form rather than dropping it on the page.
		expect(
			screen.getByRole("form", { name: "Servidor de correo" }),
		).toHaveFocus();

		// The removal opens from the keyboard, and Escape gives the focus back.
		const remove = screen.getByRole("button", { name: "Quitar configuración" });
		remove.focus();
		await user.keyboard("{Enter}");
		await screen.findByRole("dialog", {
			name: "¿Quitar la configuración del correo?",
		});
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(remove).toHaveFocus();
	});

	it("has no accessibility violations, in light and in dark", async () => {
		await open({ saved: SAVED });
		await form();
		await expectNoA11yViolations();
		document.documentElement.dataset.theme = "dark";
		try {
			await expectNoA11yViolations();
		} finally {
			delete document.documentElement.dataset.theme;
		}
	});

	it("has no accessibility violations when the environment sets the mail", async () => {
		await open({ env: ENV });
		await screen.findByRole("heading", { name: "Configurado por el entorno" });
		await expectNoA11yViolations();
	});
});

describe("in English", () => {
	it("speaks English", async () => {
		await open({ env: ENV }, "en");
		expect(
			await screen.findByRole("heading", { name: "Set by the environment" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Send test email" }),
		).toBeInTheDocument();
	});
});

describe("invitations without mail", () => {
	it("an installation admin gets a link to the mail settings", async () => {
		const { user, path } = await renderApp("/w/acme/settings/invitations", {
			db: { users: [ana, beto] },
		});
		await user.click(
			(
				await screen.findAllByRole("button", { name: "Invitar" })
			)[0] as HTMLElement,
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByRole("textbox", { name: /Correo electrónico/ }),
			"carla@example.com",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear invitación" }),
		);
		await user.click(
			await within(dialog).findByRole("link", { name: "Configurar el correo" }),
		);
		expect(path()).toBe("/admin/mail");
	});

	it("a workspace admin who does not run the installation gets no such link", async () => {
		const { user } = await renderApp("/w/acme/settings/invitations", {
			db: { users: [{ ...ana, isInstanceAdmin: false }, beto] },
		});
		await user.click(
			(
				await screen.findAllByRole("button", { name: "Invitar" })
			)[0] as HTMLElement,
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByRole("textbox", { name: /Correo electrónico/ }),
			"carla@example.com",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear invitación" }),
		);
		expect(
			await within(dialog).findByText(/no tiene correo configurado/),
		).toBeInTheDocument();
		expect(
			within(dialog).queryByRole("link", { name: "Configurar el correo" }),
		).toBeNull();
	});
});
