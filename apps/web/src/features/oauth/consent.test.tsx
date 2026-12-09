import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FakeConsent } from "../../testing/agentHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const REQUEST = "sealed-1";
const PAGE = `/oauth/consent?request_id=${REQUEST}`;

const consent = (over: Partial<FakeConsent> = {}): FakeConsent => ({
	state: "open",
	redirectUri: "https://claude.ai/api/mcp/callback",
	clientState: "xyz",
	request: {
		client: { name: "Claude" },
		redirectHost: "claude.ai",
		maxScope: "write",
		workspaces: [
			{
				id: "w1",
				name: "Acme",
				slug: "acme",
				role: "admin",
				canWrite: true,
				projects: [
					{ id: "p1", name: "Ocicat", key: "PUL" },
					{ id: "p2", name: "Operations", key: "OPS" },
				],
			},
		],
		expiresAt: Date.now() + 600_000,
		...over.request,
	},
	...over,
});

function stubLocation() {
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
	return assign;
}

afterEach(() => vi.unstubAllGlobals());

describe("the consent page", () => {
	it("names the client AND where the browser goes back to, and decides nothing by itself", async () => {
		const assign = stubLocation();
		const { db } = await renderApp(PAGE, {
			db: { consents: { [REQUEST]: consent() } },
		});
		expect(
			await screen.findByRole("heading", {
				name: "Claude quiere conectarse a Acme HQ",
			}),
		).toBeInTheDocument();
		expect(screen.getByText(/volverás a claude\.ai/)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Permitir" })).toBeEnabled();
		// Nothing was sent, nothing left the page.
		expect(db.calls.filter((c) => c.method === "POST")).toEqual([]);
		expect(assign).not.toHaveBeenCalled();
	});

	it("allows with the chosen permission and projects, and goes to the client's address", async () => {
		const assign = stubLocation();
		const { user, db } = await renderApp(PAGE, {
			db: { consents: { [REQUEST]: consent() } },
		});
		await screen.findByRole("button", { name: "Permitir" });
		await user.click(
			screen.getByRole("radio", { name: /Lectura y escritura/ }),
		);
		await user.click(
			screen.getByRole("radio", { name: "Solo algunos proyectos" }),
		);
		await user.click(
			screen.getByRole("button", { name: "Proyectos permitidos" }),
		);
		await user.click(await screen.findByRole("checkbox", { name: /Ocicat/ }));
		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: "Permitir" }));
		await waitFor(() =>
			expect(assign).toHaveBeenCalledWith(
				"https://claude.ai/api/mcp/callback?code=fake-code&state=xyz",
			),
		);
		expect(db.consentDecisions).toEqual([
			{ workspaceId: "w1", scope: "write", projectIds: ["p1"] },
		]);
		expect(db.calls.at(-1)?.body).toMatchObject({
			request_id: REQUEST,
			decision: "allow",
		});
	});

	it("starts at read-only and does not offer write to a guest", async () => {
		const guest = consent();
		const ws = guest.request.workspaces[0];
		if (ws) {
			ws.canWrite = false;
			ws.role = "guest";
		}
		await renderApp(PAGE, { db: { consents: { [REQUEST]: guest } } });
		await screen.findByRole("button", { name: "Permitir" });
		expect(screen.getByRole("radio", { name: /^Solo lectura/ })).toBeChecked();
		expect(
			screen.getByRole("radio", { name: /Lectura y escritura/ }),
		).toBeDisabled();
		expect(
			screen.getByText(/Como invitado solo puedes dar lectura/),
		).toBeInTheDocument();
	});

	it("a client that asked for read only cannot be given write", async () => {
		const readOnly = consent();
		readOnly.request.maxScope = "read";
		await renderApp(PAGE, { db: { consents: { [REQUEST]: readOnly } } });
		await screen.findByRole("button", { name: "Permitir" });
		expect(
			screen.getByRole("radio", { name: /Lectura y escritura/ }),
		).toBeDisabled();
		expect(
			screen.getByText("La aplicación pidió solo lectura."),
		).toBeInTheDocument();
	});

	it("'Cancelar' goes back to the client with access_denied", async () => {
		const assign = stubLocation();
		const { user, db } = await renderApp(PAGE, {
			db: { consents: { [REQUEST]: consent() } },
		});
		await user.click(await screen.findByRole("button", { name: "Cancelar" }));
		await waitFor(() =>
			expect(assign).toHaveBeenCalledWith(
				"https://claude.ai/api/mcp/callback?error=access_denied&state=xyz",
			),
		);
		expect(db.calls.at(-1)?.body).toEqual({
			request_id: REQUEST,
			decision: "deny",
		});
		expect(db.consentDecisions).toEqual([]);
	});

	it("only some projects with none picked is stopped before sending", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: { consents: { [REQUEST]: consent() } },
		});
		await user.click(
			await screen.findByRole("radio", { name: "Solo algunos proyectos" }),
		);
		await user.click(screen.getByRole("button", { name: "Permitir" }));
		expect(
			await screen.findByText("Elige al menos un proyecto."),
		).toBeInTheDocument();
		expect(db.calls.filter((c) => c.method === "POST")).toEqual([]);
	});

	it("says the request expired (410) and offers no button", async () => {
		await renderApp(PAGE, {
			db: { consents: { [REQUEST]: consent({ state: "expired" }) } },
		});
		expect(await screen.findByText(/caducó/)).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Permitir" }),
		).not.toBeInTheDocument();
	});

	it("says the link is not valid for this session (422)", async () => {
		await renderApp("/oauth/consent?request_id=forged", {
			db: { consents: { [REQUEST]: consent() } },
		});
		expect(
			await screen.findByText(/no es válido para tu sesión/),
		).toBeInTheDocument();
	});

	it("a missing request id says so", async () => {
		await renderApp("/oauth/consent");
		expect(await screen.findByText(/Falta la solicitud/)).toBeInTheDocument();
	});

	it("without a session it goes to the login with this page as `next`", async () => {
		const { path } = await renderApp(PAGE, {
			db: { session: null, consents: { [REQUEST]: consent() } },
		});
		await waitFor(() => expect(path()).toContain("/login?next="));
		expect(decodeURIComponent(path())).toContain(PAGE);
	});

	it("has no axe violations", async () => {
		await renderApp(PAGE, { db: { consents: { [REQUEST]: consent() } } });
		await screen.findByRole("button", { name: "Permitir" });
		await expectNoA11yViolations();
	});

	it("speaks English", async () => {
		const { makeUser } = await import("../../testing/fixtures");
		await renderApp(PAGE, {
			locale: "en",
			db: {
				users: [makeUser({ locale: "en" })],
				consents: { [REQUEST]: consent() },
			},
		});
		const dialog = await screen.findByRole("button", { name: "Allow" });
		expect(
			within(document.body).getByText(/you go back to claude\.ai/),
		).toBeInTheDocument();
		expect(dialog).toBeInTheDocument();
	});
});
