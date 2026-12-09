import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { QueryClient } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeMember, makeUser } from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import {
	makeFakeDelivery,
	makeFakeWebhook,
} from "../../testing/webhookHandlers";
import { SIGNATURE_EXAMPLE } from "./webhookSignature";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const PAGE = "/w/acme/settings/integrations/webhooks";
const HOOK = "https://hooks.example.com/ocicat";

const open = (db: Partial<FakeDb> = {}, locale?: "en") =>
	renderApp(PAGE, { db, ...(locale ? { locale } : {}) });

/** The row of the webhook whose address is `url`. */
const rowOf = async (url: string) => {
	const heading = await screen.findByRole("heading", { name: url });
	const row = heading.closest("li");
	if (!row) throw new Error(`no row for ${url}`);
	return within(row);
};
const calls = (db: FakeDb, method: string, path?: string) =>
	db.calls.filter(
		(c) => c.method === method && (path === undefined || c.path === path),
	);
/** Opens the "more actions" menu of a webhook and picks `item`. */
async function pick(
	user: Awaited<ReturnType<typeof open>>["user"],
	url: string,
	item: string,
) {
	await user.click(
		(await rowOf(url)).getByRole("button", { name: `Más acciones de ${url}` }),
	);
	await user.click(await screen.findByRole("menuitem", { name: item }));
}

describe("where the webhooks live", () => {
	it("an admin has an Integraciones tab that lands on Webhooks", async () => {
		const { user, path } = await renderApp("/w/acme/settings/members");
		const nav = await screen.findByRole("navigation", {
			name: "Secciones de ajustes",
		});
		await user.click(within(nav).getByRole("link", { name: "Integraciones" }));
		await waitFor(() => expect(path()).toBe(PAGE));
		expect(
			await screen.findByRole("heading", { level: 2, name: "Webhooks" }),
		).toBeInTheDocument();
		// The lazy page may still be loading when the address changes: wait for the section's link.
		const sub = await screen.findByRole("navigation", {
			name: "Secciones de integraciones",
		});
		await waitFor(() =>
			expect(
				within(sub).getByRole("link", { name: "Webhooks" }),
			).toHaveAttribute("aria-current", "page"),
		);
	});

	it("a member has no such tab, and the address sends them to the members list", async () => {
		const { path, db } = await renderApp(PAGE, {
			db: {
				members: { w1: [makeMember(ana, "member"), makeMember(beto, "admin")] },
			},
		});
		await waitFor(() => expect(path()).toBe("/w/acme/settings/members"));
		const nav = await screen.findByRole("navigation", {
			name: "Secciones de ajustes",
		});
		expect(
			within(nav).queryByRole("link", { name: "Integraciones" }),
		).not.toBeInTheDocument();
		expect(db.reads.some((r) => r.endsWith("/webhooks"))).toBe(false);
	});
});

describe("the list", () => {
	it("says what each webhook is doing: active, paused and why, last code and time", async () => {
		await open({
			webhooks: [
				makeFakeWebhook({
					id: "a",
					url: "https://a.example.com/hook",
					lastStatus: 204,
					lastAt: 1_700_000_000_000,
				}),
				makeFakeWebhook({
					id: "b",
					url: "https://b.example.com/hook",
					active: false,
					createdAt: 1_700_000_000_001,
				}),
				makeFakeWebhook({
					id: "c",
					url: "https://c.example.com/hook",
					pausedReason: "failures",
					lastStatus: 500,
					lastAt: 1_700_000_000_000,
					createdAt: 1_700_000_000_002,
				}),
				makeFakeWebhook({
					id: "d",
					url: "https://d.example.com/hook",
					pausedReason: "secret",
					lastStatus: 0,
					lastAt: 1_700_000_000_000,
					createdAt: 1_700_000_000_003,
					projectIds: ["p2"],
					events: ["task.status_changed"],
				}),
			],
		});
		const a = await rowOf("https://a.example.com/hook");
		expect(a.getByText("Activo")).toBeInTheDocument();
		expect(a.getByText(/^Última entrega: respuesta 204, .*2023/)).toBeVisible();
		expect(
			a.getByText("Eventos: Tarea creada, Comentario nuevo"),
		).toBeInTheDocument();
		expect(a.getByText("Proyectos: todos")).toBeInTheDocument();

		const b = await rowOf("https://b.example.com/hook");
		expect(b.getByText("Pausado")).toBeInTheDocument();
		expect(b.getByText(/^Pausado por un administrador/)).toBeInTheDocument();
		expect(b.getByText("Aún sin entregas.")).toBeInTheDocument();

		const c = await rowOf("https://c.example.com/hook");
		expect(c.getByText("En pausa por fallos")).toBeInTheDocument();
		expect(c.getByText(/tras 10 fallos seguidos/)).toBeInTheDocument();
		expect(c.getByText(/^Última entrega: error 500, /)).toBeInTheDocument();
		expect(c.getByRole("button", { name: "Reanudar" })).toBeInTheDocument();

		const d = await rowOf("https://d.example.com/hook");
		expect(d.getByText("En pausa: rota el secreto")).toBeInTheDocument();
		expect(d.getByText(/Rota el secreto para reanudarlo/)).toBeInTheDocument();
		expect(d.getByText(/^Última entrega: sin respuesta, /)).toBeInTheDocument();
		expect(d.getByText("Eventos: Cambio de estado")).toBeInTheDocument();
		expect(d.getByText("Proyectos: Operations")).toBeInTheDocument();
		expect(
			d.getByRole("button", { name: "Rotar secreto" }),
		).toBeInTheDocument();
	});

	it("is empty with a word of help, and stops offering more at 20", async () => {
		const { view } = await open();
		expect(await screen.findByText("Aún no hay webhooks")).toBeInTheDocument();
		view.unmount();
		await open({
			webhooks: Array.from({ length: 20 }, (_, i) =>
				makeFakeWebhook({
					id: `h${i}`,
					url: `https://h${i}.example.com/x`,
					createdAt: i,
				}),
			),
		});
		await rowOf("https://h19.example.com/x");
		expect(
			screen.getByRole("button", { name: "Añadir webhook" }),
		).toBeDisabled();
		expect(screen.getByText(/como máximo 20 webhooks/)).toBeInTheDocument();
	});
});

describe("creating a webhook", () => {
	it("asks for the address, the events (each explained) and the projects; the secret shows once", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Añadir webhook" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Añadir webhook",
		});
		const d = within(dialog);
		// "Red local" is only for whoever runs the installation.
		expect(d.queryByRole("checkbox", { name: "Red local" })).toBeNull();
		await user.type(d.getByRole("textbox", { name: /Dirección/ }), HOOK);
		const created = d.getByRole("checkbox", { name: "Tarea creada" });
		expect(created).toHaveAccessibleDescription(
			"Alguien crea una tarea, también por la API o un agente.",
		);
		expect(
			d.getByRole("checkbox", { name: "Comentario nuevo" }),
		).toHaveAccessibleDescription(/no lleva el texto/);
		await user.click(created);
		await user.click(d.getByRole("checkbox", { name: "Cambio de estado" }));
		expect(d.getByRole("radio", { name: "Todos los proyectos" })).toBeChecked();
		await user.click(d.getByRole("radio", { name: "Solo algunos proyectos" }));
		await user.click(d.getByRole("checkbox", { name: /Operations/ }));
		await user.click(d.getByRole("button", { name: "Crear webhook" }));

		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(calls(db, "POST", "/workspaces/w1/webhooks")[0]?.body).toEqual({
			url: HOOK,
			events: ["task.created", "task.status_changed"],
			projectIds: ["p2"],
		});
		const fresh = await screen.findByRole("status", {
			name: "Secreto del webhook",
		});
		expect(
			within(fresh).getByText(/no se volverá a mostrar/),
		).toBeInTheDocument();
		expect(within(fresh).getByText(/^whsec_/)).toBeInTheDocument();
		// Focus goes to the copy button so the secret is copied before anything else.
		await waitFor(() =>
			expect(
				within(fresh).getByRole("button", { name: "Copiar secreto" }),
			).toHaveFocus(),
		);
		const row = await rowOf(HOOK);
		expect(row.getByText("Proyectos: Operations")).toBeInTheDocument();
		await user.click(
			within(fresh).getByRole("button", { name: "Ya lo copié" }),
		);
		expect(screen.queryByText(/^whsec_/)).toBeNull();
	});

	it("needs at least one event and, with some projects, one project", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Añadir webhook" }),
		);
		const d = within(await screen.findByRole("dialog"));
		await user.type(d.getByRole("textbox", { name: /Dirección/ }), HOOK);
		await user.click(d.getByRole("radio", { name: "Solo algunos proyectos" }));
		await user.click(d.getByRole("button", { name: "Crear webhook" }));
		expect(await d.findByText("Elige al menos un evento.")).toBeInTheDocument();
		expect(d.getByText("Elige al menos un proyecto.")).toBeInTheDocument();
		expect(calls(db, "POST")).toEqual([]);
	});

	it("shows why an address was refused, without the network's details for a workspace admin", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Añadir webhook" }),
		);
		const d = within(await screen.findByRole("dialog"));
		const url = d.getByRole("textbox", { name: /Dirección/ });
		await user.click(d.getByRole("checkbox", { name: "Tarea creada" }));
		await user.type(url, "https://10.0.0.5/hook");
		await user.click(d.getByRole("button", { name: "Crear webhook" }));
		await waitFor(() =>
			expect(url).toHaveAccessibleDescription(
				/No se puede usar esa dirección\./,
			),
		);
		await user.clear(url);
		await user.type(url, "http://hooks.example.com/x");
		await user.click(d.getByRole("button", { name: "Crear webhook" }));
		// No "mark it as local network" advice for someone who cannot mark it.
		await waitFor(() =>
			expect(url).toHaveAccessibleDescription(/Usa una dirección https\./),
		);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("an installation admin sees “Red local”, gets the precise reason, and can mark it", async () => {
		const { user, db } = await open({
			users: [{ ...ana, isInstanceAdmin: true }, beto],
		});
		await user.click(
			await screen.findByRole("button", { name: "Añadir webhook" }),
		);
		const d = within(await screen.findByRole("dialog"));
		const url = d.getByRole("textbox", { name: /Dirección/ });
		await user.click(d.getByRole("checkbox", { name: "Tarea creada" }));
		await user.type(url, "http://10.0.0.5/hook");
		await user.click(d.getByRole("button", { name: "Crear webhook" }));
		await waitFor(() => expect(url).toHaveAccessibleDescription(/Red local/));
		await user.click(d.getByRole("checkbox", { name: "Red local" }));
		await user.click(d.getByRole("button", { name: "Crear webhook" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(calls(db, "POST").at(-1)?.body).toMatchObject({
			url: "http://10.0.0.5/hook",
			allowPrivate: true,
		});
		expect(
			(await rowOf("http://10.0.0.5/hook")).getByText("Red local"),
		).toBeInTheDocument();
	});
});

describe("testing and the history", () => {
	it("“Probar” sends a ping and shows what came back", async () => {
		const { user, db } = await open({ webhooks: [makeFakeWebhook()] });
		const row = await rowOf(HOOK);
		await user.click(row.getByRole("button", { name: `Probar ${HOOK}` }));
		const ok = await row.findByRole("status");
		expect(ok).toHaveTextContent("Entregado: respuesta 204 en 87 ms.");
		expect(calls(db, "POST", "/webhooks/wh1/ping")).toHaveLength(1);
		expect(
			await row.findByText(/^Última entrega: respuesta 204, /),
		).toBeInTheDocument();

		db.webhookAnswer = { status: 500, durationMs: 12 };
		await user.click(row.getByRole("button", { name: `Probar ${HOOK}` }));
		expect(await row.findByRole("alert")).toHaveTextContent(
			"Falló: respuesta 500.",
		);
		db.webhookAnswer = { status: null, durationMs: null };
		await user.click(row.getByRole("button", { name: `Probar ${HOOK}` }));
		await waitFor(() =>
			expect(row.getByRole("alert")).toHaveTextContent(/sin respuesta/),
		);
	});

	it("lists the latest deliveries with state and code, and redelivers one", async () => {
		const { user, db } = await open({
			webhooks: [makeFakeWebhook()],
			webhookDeliveries: [
				makeFakeDelivery({
					id: "d1",
					event: "task.created",
					state: "failed",
					attempt: 5,
					status: 500,
					durationMs: 30,
					createdAt: 1_700_000_100_000,
				}),
				makeFakeDelivery({
					id: "d2",
					event: "comment.created",
					state: "pending",
					attempt: 1,
					status: null,
					durationMs: null,
					createdAt: 1_700_000_200_000,
				}),
			],
		});
		const row = await rowOf(HOOK);
		const toggle = row.getByRole("button", { name: `Historial de ${HOOK}` });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		const list = await row.findByRole("list", { name: "Últimas entregas" });
		const items = await within(list).findAllByRole("listitem");
		expect(items).toHaveLength(2);
		// Newest first; a pending one cannot be sent twice.
		expect(items[0]).toHaveTextContent(/Comentario nuevo.*Pendiente/);
		expect(
			within(items[0] as HTMLElement).queryByRole("button", {
				name: /Reenviar/,
			}),
		).toBeNull();
		expect(items[1]).toHaveTextContent(
			/Tarea creada.*Fallida.*Código 500.*30 ms/,
		);
		await user.click(
			within(items[1] as HTMLElement).getByRole("button", {
				name: /^Reenviar Tarea creada del /,
			}),
		);
		expect(
			await row.findByText("Entregado: respuesta 204 en 87 ms."),
		).toBeInTheDocument();
		expect(calls(db, "POST", "/webhook-deliveries/d1/redeliver")).toHaveLength(
			1,
		);
		await waitFor(() =>
			expect(within(list).getAllByRole("listitem")).toHaveLength(3),
		);
	});
});

describe("the secret never stays in a cache", () => {
	/** Every QueryClient the app mounts during the test. */
	let clients: QueryClient[] = [];
	afterEach(() => {
		vi.restoreAllMocks();
		clients = [];
	});
	function watchClients() {
		const mount = QueryClient.prototype.mount;
		vi.spyOn(QueryClient.prototype, "mount").mockImplementation(function (
			this: QueryClient,
		) {
			clients.push(this);
			return mount.call(this);
		});
	}
	/** Everything the query and mutation caches hold (data, variables, errors), as text (never printed: assertions compare a boolean). */
	const cached = () =>
		JSON.stringify(
			clients.flatMap((c) => [
				...c
					.getQueryCache()
					.getAll()
					.map((q) => q.state),
				...c
					.getMutationCache()
					.getAll()
					.map((m) => m.state),
			]),
		);
	/** The secret on screen, read from the block that shows it. */
	const shownSecret = async () => {
		const fresh = await screen.findByRole("status", {
			name: "Secreto del webhook",
		});
		const secret = within(fresh).getByText(/^whsec_/).textContent ?? "";
		expect(secret).toMatch(/^whsec_/);
		return { fresh, secret };
	};

	it("after creating: shown only on the page, gone from every cache", async () => {
		watchClients();
		const { user } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Añadir webhook" }),
		);
		const d = within(await screen.findByRole("dialog"));
		await user.type(d.getByRole("textbox", { name: /Dirección/ }), HOOK);
		await user.click(d.getByRole("checkbox", { name: "Tarea creada" }));
		await user.click(d.getByRole("button", { name: "Crear webhook" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const { fresh, secret } = await shownSecret();
		expect(clients.length).toBeGreaterThan(0);
		await waitFor(() => expect(cached().includes(secret)).toBe(false));
		await user.click(
			within(fresh).getByRole("button", { name: "Ya lo copié" }),
		);
		expect(screen.queryByText(secret)).toBeNull();
		expect(cached().includes(secret)).toBe(false);
	});

	it("after rotating: shown only on the page, gone from every cache", async () => {
		watchClients();
		const { user } = await open({ webhooks: [makeFakeWebhook()] });
		await pick(user, HOOK, "Rotar secreto");
		const dialog = await screen.findByRole("dialog", {
			name: "¿Rotar el secreto?",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Rotar secreto" }),
		);
		const { fresh, secret } = await shownSecret();
		await waitFor(() => expect(cached().includes(secret)).toBe(false));
		await user.click(
			within(fresh).getByRole("button", { name: "Ya lo copié" }),
		);
		expect(screen.queryByText(secret)).toBeNull();
		expect(cached().includes(secret)).toBe(false);
	});
});

describe("pausing, rotating and deleting", () => {
	it("pauses and resumes from the menu", async () => {
		const { user, db } = await open({ webhooks: [makeFakeWebhook()] });
		await pick(user, HOOK, "Pausar");
		expect(await (await rowOf(HOOK)).findByText("Pausado")).toBeInTheDocument();
		expect(calls(db, "PATCH", "/webhooks/wh1").at(-1)?.body).toEqual({
			active: false,
		});
		await pick(user, HOOK, "Reanudar");
		expect(await (await rowOf(HOOK)).findByText("Activo")).toBeInTheDocument();
		expect(calls(db, "PATCH", "/webhooks/wh1").at(-1)?.body).toEqual({
			active: true,
		});
	});

	it("resumes a webhook Ocicat paused after failures", async () => {
		const { user, db } = await open({
			webhooks: [makeFakeWebhook({ pausedReason: "failures" })],
		});
		await user.click(
			(await rowOf(HOOK)).getByRole("button", { name: "Reanudar" }),
		);
		expect(await (await rowOf(HOOK)).findByText("Activo")).toBeInTheDocument();
		expect(calls(db, "PATCH").at(-1)?.body).toEqual({ active: true });
	});

	it("rotates the secret only after confirming, and shows the new one once", async () => {
		const { user, db } = await open({ webhooks: [makeFakeWebhook()] });
		await pick(user, HOOK, "Rotar secreto");
		let dialog = await screen.findByRole("dialog", {
			name: "¿Rotar el secreto?",
		});
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(calls(db, "PATCH")).toEqual([]);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: `Más acciones de ${HOOK}` }),
			).toHaveFocus(),
		);

		await pick(user, HOOK, "Rotar secreto");
		dialog = await screen.findByRole("dialog", { name: "¿Rotar el secreto?" });
		await user.click(
			within(dialog).getByRole("button", { name: "Rotar secreto" }),
		);
		const fresh = await screen.findByRole("status", {
			name: "Secreto del webhook",
		});
		expect(within(fresh).getByText(/^whsec_/)).toBeInTheDocument();
		expect(calls(db, "PATCH").at(-1)?.body).toEqual({ rotateSecret: true });
		await waitFor(() =>
			expect(
				within(fresh).getByRole("button", { name: "Copiar secreto" }),
			).toHaveFocus(),
		);
	});

	it("deletes after confirming: focus to the heading and a notice", async () => {
		const { user, db } = await open({ webhooks: [makeFakeWebhook()] });
		await pick(user, HOOK, "Borrar");
		const dialog = await screen.findByRole("dialog", {
			name: "¿Borrar el webhook?",
		});
		expect(dialog).toHaveAccessibleDescription(new RegExp(HOOK));
		await user.click(within(dialog).getByRole("button", { name: "Borrar" }));
		await waitFor(() =>
			expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
		);
		expect(await screen.findByText("Webhook borrado")).toBeInTheDocument();
		expect(calls(db, "DELETE", "/webhooks/wh1")).toHaveLength(1);
		expect(screen.queryByRole("heading", { name: HOOK })).toBeNull();
	});

	it("edits the events and projects of a webhook", async () => {
		const { user, db } = await open({ webhooks: [makeFakeWebhook()] });
		await pick(user, HOOK, "Editar");
		const d = within(
			await screen.findByRole("dialog", { name: "Editar webhook" }),
		);
		expect(d.getByRole("textbox", { name: /Dirección/ })).toHaveValue(HOOK);
		expect(d.getByRole("checkbox", { name: "Tarea creada" })).toBeChecked();
		await user.click(d.getByRole("checkbox", { name: "Tarea creada" }));
		await user.click(d.getByRole("checkbox", { name: "Tarea borrada" }));
		await user.click(d.getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(calls(db, "PATCH", "/webhooks/wh1").at(-1)?.body).toEqual({
			url: HOOK,
			events: ["task.deleted", "comment.created"],
			projectIds: null,
		});
		// The menu item that opened the dialog is gone: focus goes back to the menu's button.
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: `Más acciones de ${HOOK}` }),
			).toHaveFocus(),
		);
		expect(await screen.findByText("Webhook guardado")).toBeInTheDocument();
		expect(
			await (await rowOf(HOOK)).findByText(
				"Eventos: Tarea borrada, Comentario nuevo",
			),
		).toBeInTheDocument();
	});
});

describe("the signature", () => {
	it("explains how to verify it with a short example", async () => {
		await open({ webhooks: [makeFakeWebhook()] });
		const heading = await screen.findByRole("heading", {
			name: "Cómo verificar la firma",
		});
		const section = heading.closest("section");
		if (!section) throw new Error("no section");
		const code = within(section).getByText(/createHmac/);
		expect(code).toHaveTextContent(/ocicat-signature/);
		expect(code).toHaveTextContent(/timingSafeEqual/);
		expect(
			within(section).getByRole("button", { name: "Copiar ejemplo" }),
		).toBeInTheDocument();
	});
});

describe("the signature example", () => {
	type Verify = (
		secret: string,
		req: { headers: Record<string, string> },
		rawBody: string,
	) => boolean;
	/** The example as a reader would paste it (its import is the only line that needs Node). */
	const verify = new Function(
		"createHmac",
		"timingSafeEqual",
		`${SIGNATURE_EXAMPLE.replace(/^import .*$/m, "")}\nreturn verify;`,
	)(createHmac, timingSafeEqual) as Verify;
	/** How the sender signs (`signBody` in apps/server/src/webhooks.ts). */
	const sign = (secret: string, body: string, t: number) =>
		`t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
	const now = () => Math.floor(Date.now() / 1000);

	it("accepts what Ocicat signs and refuses a changed body, another secret or an old signature", () => {
		const body = JSON.stringify({ id: "e1", event: "ping" });
		const req = (header: string) => ({
			headers: { "ocicat-signature": header },
		});
		expect(verify("whsec_a", req(sign("whsec_a", body, now())), body)).toBe(
			true,
		);
		expect(
			verify("whsec_a", req(sign("whsec_a", body, now())), `${body} `),
		).toBe(false);
		expect(verify("whsec_b", req(sign("whsec_a", body, now())), body)).toBe(
			false,
		);
		expect(
			verify("whsec_a", req(sign("whsec_a", body, now() - 600)), body),
		).toBe(false);
		expect(verify("whsec_a", req("t=1,v1=zz"), body)).toBe(false);
	});
});

describe("keyboard, accessibility and language", () => {
	it("works from the keyboard: the dialog opens with Enter and Escape gives the focus back", async () => {
		const { user } = await open({ webhooks: [makeFakeWebhook()] });
		const add = await screen.findByRole("button", { name: "Añadir webhook" });
		add.focus();
		await user.keyboard("{Enter}");
		const dialog = await screen.findByRole("dialog", {
			name: "Añadir webhook",
		});
		expect(
			within(dialog).getByRole("textbox", { name: /Dirección/ }),
		).toHaveFocus();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(add).toHaveFocus();
	});

	it("a code block takes the keyboard focus: on a phone it scrolls sideways in its own box", async () => {
		const { user } = await open({ webhooks: [makeFakeWebhook()] });
		const heading = await screen.findByRole("heading", {
			name: "Cómo verificar la firma",
		});
		const code = heading.closest("section")?.querySelector("pre");
		expect(code).toHaveTextContent(/createHmac/);
		expect(code).toHaveAttribute("tabindex", "0");
		// It sits in the tab order right before its copy button.
		const copy = screen.getByRole("button", { name: "Copiar ejemplo" });
		code?.focus();
		await user.tab();
		expect(copy).toHaveFocus();
	});

	it("has no accessibility violations, in light and in dark", async () => {
		const { user } = await open({
			webhooks: [
				makeFakeWebhook(),
				makeFakeWebhook({
					id: "wh2",
					url: "https://b.example.com/x",
					pausedReason: "failures",
					lastStatus: 500,
					lastAt: 1,
				}),
			],
			webhookDeliveries: [makeFakeDelivery()],
		});
		const row = await rowOf(HOOK);
		await user.click(row.getByRole("button", { name: `Historial de ${HOOK}` }));
		await row.findByRole("list", { name: "Últimas entregas" });
		await expectNoA11yViolations();
		document.documentElement.dataset.theme = "dark";
		try {
			await expectNoA11yViolations();
		} finally {
			delete document.documentElement.dataset.theme;
		}
		await user.click(screen.getByRole("button", { name: "Añadir webhook" }));
		await screen.findByRole("dialog");
		await expectNoA11yViolations();
	});

	it("speaks English", async () => {
		await open(
			{
				webhooks: [makeFakeWebhook()],
				users: [{ ...ana, locale: "en" }, beto],
			},
			"en",
		);
		expect(
			await screen.findByRole("button", { name: "Add webhook" }),
		).toBeInTheDocument();
		expect(
			(await rowOf(HOOK)).getByText("Events: Task created, New comment"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("heading", { name: "How to verify the signature" }),
		).toBeInTheDocument();
	});
});

describe("the styles", () => {
	const read = () =>
		readFileSync(`${import.meta.dirname}/Integrations.module.css`, "utf8");

	it("wrap at 360 px: long addresses break, rows and actions wrap, code scrolls in its own box", () => {
		const css = read();
		expect(css).toMatch(/\.url\s*{[^}]*overflow-wrap:\s*anywhere/);
		expect(css).toMatch(/\.head\s*{[^}]*flex-wrap:\s*wrap/);
		expect(css).toMatch(/\.actions\s*{[^}]*flex-wrap:\s*wrap/);
		expect(css).not.toMatch(/min-width:\s*[3-9]\d\dpx/);
	});

	it("take every color from the theme tokens, so dark mode follows", () => {
		const css = read();
		expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(css).not.toMatch(/\brgba?\(/);
		expect(css).not.toMatch(/\bhsla?\(/);
	});
});
