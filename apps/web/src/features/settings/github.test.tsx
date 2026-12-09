import { QueryClient } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeMember, makeUser } from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import {
	FAKE_PUBLIC_URL,
	makeFakeGithubIntegration,
} from "../../testing/integrationHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const PAGE = "/w/acme/settings/integrations/github";
const REPO = "acme/web";
const EVENTS_URL = `${FAKE_PUBLIC_URL}/api/v1/integrations/github/gh1/events`;

const open = (db: Partial<FakeDb> = {}, locale?: "en") =>
	renderApp(PAGE, { db, ...(locale ? { locale } : {}) });

/** The row of the repository named `label`. */
const rowOf = async (label: string) => {
	const heading = await screen.findByRole("heading", { name: label });
	const row = heading.closest("li");
	if (!row) throw new Error(`no row for ${label}`);
	return within(row);
};
const calls = (db: FakeDb, method: string, path?: string) =>
	db.calls.filter(
		(c) => c.method === method && (path === undefined || c.path === path),
	);
/** Opens the "more actions" menu of a repository and picks `item`. */
async function pick(
	user: Awaited<ReturnType<typeof open>>["user"],
	label: string,
	item: string,
) {
	await user.click(
		(await rowOf(label)).getByRole("button", {
			name: `Más acciones de ${label}`,
		}),
	);
	await user.click(await screen.findByRole("menuitem", { name: item }));
}
/** Connects `label` through the dialog and returns the block with what to paste in GitHub. */
async function connect(
	user: Awaited<ReturnType<typeof open>>["user"],
	label: string,
) {
	await user.click(
		await screen.findByRole("button", { name: "Conectar un repositorio" }),
	);
	const d = within(
		await screen.findByRole("dialog", { name: "Conectar un repositorio" }),
	);
	await user.type(d.getByRole("textbox", { name: /Repositorio/ }), label);
	await user.click(d.getByRole("button", { name: "Conectar" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	return screen.findByRole("status", { name: `Datos para conectar ${label}` });
}

describe("where GitHub lives", () => {
	it("is a section of Integraciones next to Webhooks", async () => {
		const { user, path } = await renderApp(
			"/w/acme/settings/integrations/webhooks",
		);
		const sub = await screen.findByRole("navigation", {
			name: "Secciones de integraciones",
		});
		await user.click(within(sub).getByRole("link", { name: "GitHub" }));
		await waitFor(() => expect(path()).toBe(PAGE));
		expect(
			await screen.findByRole("heading", { level: 2, name: "GitHub" }),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(within(sub).getByRole("link", { name: "GitHub" })).toHaveAttribute(
				"aria-current",
				"page",
			),
		);
	});

	it("a member is sent away and the page asks nothing", async () => {
		const { path, db } = await renderApp(PAGE, {
			db: {
				members: { w1: [makeMember(ana, "member"), makeMember(beto, "admin")] },
			},
		});
		await waitFor(() => expect(path()).toBe("/w/acme/settings/members"));
		expect(db.reads.some((r) => r.endsWith("/integrations/github"))).toBe(
			false,
		);
	});
});

describe("the list", () => {
	it("shows each repository's events address, the last event, and its moves", async () => {
		await open({
			githubIntegrations: [
				makeFakeGithubIntegration(),
				makeFakeGithubIntegration({
					id: "gh2",
					label: "acme/api",
					eventsUrl: `${FAKE_PUBLIC_URL}/api/v1/integrations/github/gh2/events`,
					lastEventAt: 1_700_000_000_000,
					moveOnOpen: false,
					createdAt: 1_700_000_000_001,
				}),
			],
		});
		const web = await rowOf(REPO);
		expect(web.getByText(EVENTS_URL)).toBeInTheDocument();
		expect(
			web.getByRole("button", { name: "Copiar dirección" }),
		).toBeInTheDocument();
		expect(
			web.getByText("Aún no llegó ningún evento de GitHub."),
		).toBeInTheDocument();
		expect(
			web.getByRole("switch", { name: "Mover al abrir la PR" }),
		).toBeChecked();
		expect(
			web.getByRole("switch", { name: "Mover al fusionar" }),
		).toBeChecked();
		expect(
			web.getByRole("switch", { name: "Mover al abrir la PR" }),
		).toHaveAccessibleDescription(/primer estado «en curso»/);

		const api = await rowOf("acme/api");
		expect(api.getByText(/^Último evento recibido: .*2023/)).toBeVisible();
		expect(
			api.getByRole("switch", { name: "Mover al abrir la PR" }),
		).not.toBeChecked();
	});

	it("is empty with a word of help, and stops offering more at 20", async () => {
		const { view } = await open();
		expect(
			await screen.findByText("Aún no hay repositorios conectados"),
		).toBeInTheDocument();
		view.unmount();
		await open({
			githubIntegrations: Array.from({ length: 20 }, (_, i) =>
				makeFakeGithubIntegration({
					id: `g${i}`,
					label: `acme/r${i}`,
					createdAt: i,
				}),
			),
		});
		await rowOf("acme/r19");
		expect(
			screen.getByRole("button", { name: "Conectar un repositorio" }),
		).toBeDisabled();
		expect(screen.getByText(/como máximo 20 repositorios/)).toBeInTheDocument();
	});
});

describe("connecting a repository", () => {
	it("asks for a name, then shows the address and the secret once, with GitHub's steps", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Conectar un repositorio" }),
		);
		const d = within(
			await screen.findByRole("dialog", { name: "Conectar un repositorio" }),
		);
		await user.click(d.getByRole("button", { name: "Conectar" }));
		expect(await d.findByText("Este campo es obligatorio")).toBeInTheDocument();
		expect(calls(db, "POST")).toEqual([]);
		await user.type(d.getByRole("textbox", { name: /Repositorio/ }), REPO);
		await user.click(d.getByRole("button", { name: "Conectar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(
			calls(db, "POST", "/workspaces/w1/integrations/github")[0]?.body,
		).toEqual({ label: REPO });

		const fresh = await screen.findByRole("status", {
			name: `Datos para conectar ${REPO}`,
		});
		const f = within(fresh);
		expect(f.getByText(/el secreto no se volverá a mostrar/)).toBeVisible();
		const steps = f.getByRole("list", { name: "Pasos en GitHub" });
		expect(steps.tagName).toBe("OL");
		const items = within(steps).getAllByRole("listitem");
		expect(items).toHaveLength(6);
		expect(items[0]).toHaveTextContent(/Settings → Webhooks → Add webhook/);
		expect(items[1]).toHaveTextContent(/Payload URL/);
		expect(
			within(items[1] as HTMLElement).getByText(/\/events$/),
		).toHaveTextContent(
			/^https:\/\/ocicat\.example\.com\/api\/v1\/integrations\/github\/gh\d+\/events$/,
		);
		expect(items[2]).toHaveTextContent(/application\/json/);
		expect(within(items[3] as HTMLElement).getByText(/^whsec_/)).toBeVisible();
		expect(items[4]).toHaveTextContent(/Pull requests/);
		expect(items[4]).toHaveTextContent(/Pushes/);
		expect(f.getByRole("button", { name: "Copiar dirección" })).toBeVisible();
		expect(f.getByRole("button", { name: "Copiar secreto" })).toBeVisible();
		// The first thing to paste in GitHub is the address: focus goes to its copy button.
		await waitFor(() =>
			expect(f.getByRole("button", { name: "Copiar dirección" })).toHaveFocus(),
		);
		expect(await rowOf(REPO)).toBeTruthy();

		await user.click(f.getByRole("button", { name: "Ya lo copié" }));
		expect(screen.queryByText(/^whsec_/)).toBeNull();
	});
});

describe("the secret never stays in a cache", () => {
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
	/** Everything the query and mutation caches hold, as text (never printed: assertions compare a boolean). */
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
	const secretIn = (block: HTMLElement) => {
		const secret = within(block).getByText(/^whsec_/).textContent ?? "";
		expect(secret).toMatch(/^whsec_/);
		return secret;
	};

	it("after connecting: shown only on the page, gone from every cache", async () => {
		watchClients();
		const { user } = await open();
		const fresh = await connect(user, REPO);
		const secret = secretIn(fresh);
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
		const { user } = await open({
			githubIntegrations: [makeFakeGithubIntegration()],
		});
		await pick(user, REPO, "Rotar secreto");
		const dialog = await screen.findByRole("dialog", {
			name: "¿Rotar el secreto?",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Rotar secreto" }),
		);
		const fresh = await screen.findByRole("status", {
			name: `Secreto nuevo de ${REPO}`,
		});
		const secret = secretIn(fresh);
		await waitFor(() => expect(cached().includes(secret)).toBe(false));
		await user.click(
			within(fresh).getByRole("button", { name: "Ya lo copié" }),
		);
		expect(screen.queryByText(secret)).toBeNull();
		expect(cached().includes(secret)).toBe(false);
	});
});

describe("moves, rotating and disconnecting", () => {
	it("turns each move off and on", async () => {
		const { user, db } = await open({
			githubIntegrations: [makeFakeGithubIntegration()],
		});
		const row = await rowOf(REPO);
		await user.click(row.getByRole("switch", { name: "Mover al abrir la PR" }));
		await waitFor(() =>
			expect(
				row.getByRole("switch", { name: "Mover al abrir la PR" }),
			).not.toBeChecked(),
		);
		expect(calls(db, "PATCH", "/integrations/gh1").at(-1)?.body).toEqual({
			moveOnOpen: false,
		});
		await user.click(row.getByRole("switch", { name: "Mover al fusionar" }));
		await waitFor(() =>
			expect(
				row.getByRole("switch", { name: "Mover al fusionar" }),
			).not.toBeChecked(),
		);
		expect(calls(db, "PATCH", "/integrations/gh1").at(-1)?.body).toEqual({
			moveOnMerge: false,
		});
		await user.click(row.getByRole("switch", { name: "Mover al abrir la PR" }));
		await waitFor(() =>
			expect(
				row.getByRole("switch", { name: "Mover al abrir la PR" }),
			).toBeChecked(),
		);
		expect(calls(db, "PATCH", "/integrations/gh1").at(-1)?.body).toEqual({
			moveOnOpen: true,
		});
		expect(db.githubIntegrations[0]?.moveOnOpen).toBe(true);
		expect(db.githubIntegrations[0]?.moveOnMerge).toBe(false);
	});

	it("says so when a move cannot be saved, and keeps the switch as it was", async () => {
		const { user } = await open({
			githubIntegrations: [makeFakeGithubIntegration()],
			failures: {
				"PATCH /integrations/gh1": {
					status: 403,
					code: "forbidden",
					message: "No tienes permiso para hacer esto",
				},
			},
		});
		const row = await rowOf(REPO);
		await user.click(row.getByRole("switch", { name: "Mover al fusionar" }));
		expect(
			await screen.findByText("No tienes permiso para hacer esto"),
		).toBeInTheDocument();
		expect(
			row.getByRole("switch", { name: "Mover al fusionar" }),
		).toBeChecked();
	});

	it("rotates the secret only after confirming, and shows the new one once", async () => {
		const { user, db } = await open({
			githubIntegrations: [makeFakeGithubIntegration()],
		});
		await pick(user, REPO, "Rotar secreto");
		let dialog = await screen.findByRole("dialog", {
			name: "¿Rotar el secreto?",
		});
		expect(dialog).toHaveAccessibleDescription(/GitHub no podrá entregar/);
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(calls(db, "POST")).toEqual([]);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: `Más acciones de ${REPO}` }),
			).toHaveFocus(),
		);

		await pick(user, REPO, "Rotar secreto");
		dialog = await screen.findByRole("dialog", { name: "¿Rotar el secreto?" });
		await user.click(
			within(dialog).getByRole("button", { name: "Rotar secreto" }),
		);
		const fresh = await screen.findByRole("status", {
			name: `Secreto nuevo de ${REPO}`,
		});
		expect(within(fresh).getByText(/^whsec_/)).toBeInTheDocument();
		expect(
			within(within(fresh).getByRole("list", { name: "Pasos en GitHub" }))
				.getAllByRole("listitem")
				.map((li) => li.textContent),
		).toEqual([
			expect.stringMatching(/edita el webhook de Ocicat/),
			expect.stringMatching(/Secret/),
			expect.stringMatching(/Update webhook/),
		]);
		expect(calls(db, "POST", "/integrations/gh1/rotate-secret")).toHaveLength(
			1,
		);
		await waitFor(() =>
			expect(
				within(fresh).getByRole("button", { name: "Copiar secreto" }),
			).toHaveFocus(),
		);
		expect(await screen.findByText("Secreto rotado")).toBeInTheDocument();
	});

	it("disconnects after confirming: focus to the heading and a notice", async () => {
		const { user, db } = await open({
			githubIntegrations: [makeFakeGithubIntegration()],
		});
		await pick(user, REPO, "Desconectar");
		const dialog = await screen.findByRole("dialog", {
			name: "¿Desconectar el repositorio?",
		});
		expect(dialog).toHaveAccessibleDescription(new RegExp(REPO));
		expect(dialog).toHaveAccessibleDescription(/enlaces .* se quedan/);
		await user.click(
			within(dialog).getByRole("button", { name: "Desconectar" }),
		);
		await waitFor(() =>
			expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
		);
		expect(
			await screen.findByText("Repositorio desconectado"),
		).toBeInTheDocument();
		expect(calls(db, "DELETE", "/integrations/gh1")).toHaveLength(1);
		expect(screen.queryByRole("heading", { name: REPO })).toBeNull();
	});
});

describe("keyboard, accessibility and language", () => {
	it("works from the keyboard: the dialog opens with Enter and Escape gives the focus back", async () => {
		const { user } = await open({
			githubIntegrations: [makeFakeGithubIntegration()],
		});
		const add = await screen.findByRole("button", {
			name: "Conectar un repositorio",
		});
		add.focus();
		await user.keyboard("{Enter}");
		const dialog = await screen.findByRole("dialog", {
			name: "Conectar un repositorio",
		});
		expect(
			within(dialog).getByRole("textbox", { name: /Repositorio/ }),
		).toHaveFocus();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(add).toHaveFocus();
		// A switch toggles with Space.
		const sw = (await rowOf(REPO)).getByRole("switch", {
			name: "Mover al fusionar",
		});
		sw.focus();
		await user.keyboard(" ");
		await waitFor(() => expect(sw).not.toBeChecked());
	});

	it("has no accessibility violations, in light and in dark", async () => {
		const { user } = await open({
			githubIntegrations: [
				makeFakeGithubIntegration(),
				makeFakeGithubIntegration({
					id: "gh2",
					label: "acme/api",
					lastEventAt: 1,
					createdAt: 2,
				}),
			],
		});
		await connect(user, "acme/docs");
		await expectNoA11yViolations();
		document.documentElement.dataset.theme = "dark";
		try {
			await expectNoA11yViolations();
		} finally {
			delete document.documentElement.dataset.theme;
		}
		await user.click(
			screen.getByRole("button", { name: "Conectar un repositorio" }),
		);
		await screen.findByRole("dialog");
		await expectNoA11yViolations();
	});

	it("speaks English", async () => {
		await open(
			{
				githubIntegrations: [makeFakeGithubIntegration()],
				users: [{ ...ana, locale: "en" }, beto],
			},
			"en",
		);
		expect(
			await screen.findByRole("button", { name: "Connect a repository" }),
		).toBeInTheDocument();
		const row = await rowOf(REPO);
		expect(
			row.getByRole("switch", { name: "Move when the PR opens" }),
		).toBeInTheDocument();
		expect(
			row.getByText("No event from GitHub has arrived yet."),
		).toBeInTheDocument();
	});
});
