import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeInstance, makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const unverified = { ...ana, emailVerified: false };

/** Ajustes → Personal, with the installation's mail on or off and Ana verified or not. */
const open = (
	opts: { mail?: boolean; verified?: boolean; timeZone?: string } = {},
	more: Parameters<typeof renderApp>[1] = {},
) =>
	renderApp("/settings/profile", {
		...more,
		db: {
			users: [opts.verified === false ? unverified : ana, beto],
			instance: makeInstance({
				mail: opts.mail ?? true,
				timeZone: opts.timeZone ?? "America/Bogota",
			}),
			...more.db,
		},
	});

const section = () =>
	screen.findByRole("region", { name: "Avisos" }).then((r) => within(r));
const sw = (name: string) => screen.getByRole("switch", { name });
const patches = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) =>
	db.calls
		.filter((c) => c.method === "PATCH" && c.path === "/auth/me")
		.map((c) => c.body);
const verifyCalls = (db: { calls: { method: string; path: string }[] }) =>
	db.calls.filter(
		(c) => c.method === "POST" && c.path === "/auth/me/verify-email",
	);

describe("Ajustes → Personal: an email that is not verified", () => {
	it("offers the link and says where it went", async () => {
		const { user, db } = await open({ verified: false });
		expect(
			await screen.findByText(/Tu correo no está verificado/),
		).toBeInTheDocument();
		await user.click(
			screen.getByRole("button", { name: "Enviar enlace de verificación" }),
		);
		const sent = await screen.findByText(
			"Te enviamos un enlace a ana@example.com. Vence en 24 horas.",
		);
		expect(sent.closest('[role="status"]')).not.toBeNull();
		expect(verifyCalls(db)).toHaveLength(1);
		expect(db.verifyTokens).toEqual({ "verify-1": "u1" });
		await expectNoA11yViolations();
	});

	it("without mail the button is off and says why", async () => {
		const { db } = await open({ verified: false, mail: false });
		const button = await screen.findByRole("button", {
			name: "Enviar enlace de verificación",
		});
		expect(button).toBeDisabled();
		expect(button).toHaveAccessibleDescription(
			"No se puede enviar: esta instalación no tiene el correo configurado. Avisa a quien la administra.",
		);
		expect(verifyCalls(db)).toHaveLength(0);
		await expectNoA11yViolations();
	});

	it("a mail that fails is said, without blaming the person", async () => {
		const { user } = await open(
			{ verified: false },
			{ db: { verifyMailFails: true } },
		);
		await user.click(
			await screen.findByRole("button", {
				name: "Enviar enlace de verificación",
			}),
		);
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent(
			"No pudimos enviar el correo. Inténtalo más tarde o avisa a quien administra la instalación.",
		);
	});

	it("verified meanwhile (another tab, the link): says so and the notice goes", async () => {
		const { user, db } = await open({ verified: false });
		const button = await screen.findByRole("button", {
			name: "Enviar enlace de verificación",
		});
		db.users = db.users.map((u) =>
			u.id === "u1" ? { ...u, emailVerified: true } : u,
		);
		await user.click(button);
		expect(
			await screen.findByText("Tu correo ya está verificado."),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.queryByText(/Tu correo no está verificado/)).toBeNull(),
		);
		expect(screen.getByText("Verificado")).toBeInTheDocument();
	});

	it("mail removed meanwhile: says the installation has none and turns the button off", async () => {
		const { user, db } = await open({ verified: false });
		const button = await screen.findByRole("button", {
			name: "Enviar enlace de verificación",
		});
		db.instance = { ...db.instance, mail: false };
		await user.click(button);
		await waitFor(() => expect(button).toBeDisabled());
		expect(screen.queryByRole("alert")).toBeNull();
		expect(button).toHaveAccessibleDescription(
			"No se puede enviar: esta instalación no tiene el correo configurado. Avisa a quien la administra.",
		);
	});

	it("the 6th link in an hour is refused with a clear message", async () => {
		const { user } = await open(
			{ verified: false },
			{ db: { verifyHits: { u1: 5 } } },
		);
		await user.click(
			await screen.findByRole("button", {
				name: "Enviar enlace de verificación",
			}),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Pediste demasiados enlaces seguidos. Vuelve a probar en 60 min.",
		);
	});

	it("turns verified live when the link is followed in another tab", async () => {
		const rt = installRealtime();
		const { db } = await open({ verified: false });
		await screen.findByText(/Tu correo no está verificado/);
		const notices = await section();
		expect(notices.getByRole("switch", { name: "Menciones" })).toBeDisabled();
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		db.users = db.users.map((u) =>
			u.id === "u1" ? { ...u, emailVerified: true } : u,
		);
		act(() => rt.event({ type: "me", workspaceId: "w1", at: 1 }));
		expect(await screen.findByText("Verificado")).toBeInTheDocument();
		expect(screen.queryByText(/Tu correo no está verificado/)).toBeNull();
		await waitFor(() =>
			expect(notices.getByRole("switch", { name: "Menciones" })).toBeEnabled(),
		);
	});
});

describe("'Ajustes → Personal → Avisos'", () => {
	it("one switch per kind, the inbox always on, saved at once (keyboard)", async () => {
		const { user, db } = await open();
		const notices = await section();
		expect(
			notices.getByText(/Tu bandeja de Ocicat recibe siempre todos los avisos/),
		).toBeInTheDocument();
		const states = [
			"Menciones",
			"Asignaciones",
			"Comentarios",
			"Tareas cerradas",
			"Tareas nuevas",
		].map((name) => [name, (sw(name) as HTMLInputElement).checked]);
		expect(states).toEqual([
			["Menciones", true],
			["Asignaciones", true],
			["Comentarios", false],
			["Tareas cerradas", false],
			["Tareas nuevas", false],
		]);
		sw("Comentarios").focus();
		await user.keyboard(" ");
		expect(sw("Comentarios")).toBeChecked();
		await waitFor(() =>
			expect(patches(db)).toEqual([
				{ notifyPrefs: { email: { comment: true } } },
			]),
		);
		expect(db.notifyPrefs.u1?.email.comment).toBe(true);
		await expectNoA11yViolations();
	});

	it("the daily digest, at an hour of the installation's zone", async () => {
		const { user, db } = await open();
		const notices = await section();
		expect(
			notices.getByText(
				"En la zona horaria de la instalación: America/Bogota.",
			),
		).toBeInTheDocument();
		const digest = sw("Resumen diario");
		expect(digest).not.toBeChecked();
		const hour = notices.getByRole("combobox", { name: "Hora del resumen" });
		expect(hour).toHaveTextContent("08:00");
		await user.click(digest);
		await waitFor(() =>
			expect(patches(db)).toEqual([
				{ notifyPrefs: { digest: { enabled: true } } },
			]),
		);
		await user.click(hour);
		await user.click(await screen.findByRole("option", { name: "07:00" }));
		await waitFor(() =>
			expect(patches(db).at(-1)).toEqual({
				notifyPrefs: { digest: { hour: 7 } },
			}),
		);
		expect(db.notifyPrefs.u1?.digest).toEqual({ enabled: true, hour: 7 });
		await expectNoA11yViolations();
	});

	it("a change that is not saved goes back and says so", async () => {
		const { user } = await open(
			{},
			{
				db: {
					failures: {
						"PATCH /auth/me": {
							status: 500,
							code: "internal",
							message: "Internal error",
						},
					},
				},
			},
		);
		await section();
		await user.click(sw("Menciones"));
		expect(
			await screen.findByText("Algo salió mal. Inténtalo de nuevo."),
		).toBeInTheDocument();
		await waitFor(() => expect(sw("Menciones")).toBeChecked());
	});

	it("an hour the server refuses (422) goes back and shows its reason", async () => {
		const { user } = await open(
			{},
			{
				db: {
					notifyPrefs: {
						u1: {
							email: {
								mention: true,
								assigned: true,
								comment: false,
								status: false,
								created: false,
							},
							digest: { enabled: true, hour: 8 },
						},
					},
					failures: {
						"PATCH /auth/me": {
							status: 422,
							code: "validation",
							message:
								"Valor no válido en «notifyPrefs.digest.hour»: Too big: expected number to be <=23",
							details: { field: "notifyPrefs.digest.hour" },
						},
					},
				},
			},
		);
		const notices = await section();
		const hour = notices.getByRole("combobox", { name: "Hora del resumen" });
		await user.click(hour);
		await user.click(await screen.findByRole("option", { name: "23:00" }));
		expect(
			await screen.findByText(/Valor no válido en «notifyPrefs.digest.hour»/),
		).toBeInTheDocument();
		await waitFor(() => expect(hour).toHaveTextContent("08:00"));
	});

	it("without mail everything is off and explained", async () => {
		await open({ mail: false });
		const notices = await section();
		const note =
			"Esta instalación no tiene el correo configurado: los avisos solo llegan a tu bandeja. Avisa a quien la administra si quieres recibirlos por correo.";
		expect(notices.getByText(note)).toBeInTheDocument();
		for (const name of ["Menciones", "Tareas nuevas", "Resumen diario"]) {
			expect(sw(name)).toBeDisabled();
			expect(sw(name)).toHaveAccessibleDescription(
				expect.stringContaining(note),
			);
		}
		expect(
			notices.getByRole("combobox", { name: "Hora del resumen" }),
		).toBeDisabled();
		await expectNoA11yViolations();
	});

	it("with the email not verified everything is off and explained", async () => {
		await open({ verified: false });
		const notices = await section();
		const note =
			"Verifica tu correo (arriba, en Tu perfil) para recibir avisos por correo.";
		expect(notices.getByText(note)).toBeInTheDocument();
		expect(sw("Asignaciones")).toBeDisabled();
		expect(sw("Asignaciones")).toHaveAccessibleDescription(
			expect.stringContaining(note),
		);
		expect(sw("Resumen diario")).toBeDisabled();
	});

	it("in English", async () => {
		await open(
			{},
			{ locale: "en", db: { users: [{ ...ana, locale: "en" }, beto] } },
		);
		const notices = await screen
			.findByRole("region", { name: "Notifications" })
			.then((r) => within(r));
		expect(notices.getByRole("switch", { name: "Mentions" })).toBeChecked();
		expect(
			notices.getByText("In the installation's time zone: America/Bogota."),
		).toBeInTheDocument();
	});
});
