import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { FakeAgent } from "../../testing/agentHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import type { FakeToken } from "../../testing/tokenHandlers";

const PAGE = "/w/acme/settings/agent-members";
const NOTICE = "Tokens de agentes sin creador registrado";

const agent = (id: string, name: string): FakeAgent => ({
	id,
	workspaceId: "w1",
	name,
	avatarUrl: null,
	avatarColor: "violet",
	createdAt: 1_700_000_000_000,
	disabled: false,
	webhook: null,
	failures: 0,
});

/** A live token of an agent; `createdBy: null` is one made with 1.0.0. */
const token = (
	id: string,
	userId: string,
	name: string,
	over: Partial<FakeToken> = {},
): FakeToken => ({
	id,
	userId,
	workspaceId: "w1",
	name,
	prefix: `${id}Pref1`.slice(0, 8),
	scope: "write",
	projectIds: null,
	createdAt: 1_700_000_000_000,
	lastUsedAt: null,
	expiresAt: null,
	revokedAt: null,
	clientName: null,
	kind: "pat",
	createdBy: null,
	...over,
});

const agents = [agent("a1", "Robo"), agent("a2", "Lupa")];

describe("agent tokens with no recorded creator", () => {
	it("shows no notice when every live agent token has a known creator", async () => {
		await renderApp(PAGE, {
			db: {
				agents,
				tokens: [
					token("k1", "a1", "Known", { createdBy: "u1" }),
					token("k2", "a1", "Revoked", { revokedAt: 1 }),
				],
			},
		});
		expect(
			await screen.findByRole("button", { name: "Administrar Robo" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("region", { name: NOTICE }),
		).not.toBeInTheDocument();
	});

	it("lists them with their agent and says what to do, without revoking anything", async () => {
		const { db } = await renderApp(PAGE, {
			db: {
				agents,
				tokens: [
					token("k1", "a1", "Server box"),
					token("k2", "a2", "Laptop", { createdAt: 1_700_000_100_000 }),
					token("k3", "a1", "Known", { createdBy: "u1" }),
				],
			},
		});
		const notice = await screen.findByRole("region", { name: NOTICE });
		expect(notice).toHaveTextContent(
			"2 tokens de agentes se crearon antes de que Ocicat registrara quién los hizo. Si alguno lo hizo una persona que desactivaste, revócalo.",
		);
		const rows = within(notice).getAllByRole("listitem");
		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining("Server box"),
			expect.stringContaining("Laptop"),
		]);
		expect(rows[0]).toHaveTextContent("Robo");
		expect(rows[1]).toHaveTextContent("Lupa");
		expect(db.tokens.every((t) => t.revokedAt === null)).toBe(true);
		await expectNoA11yViolations();
	});

	it("names the agent on each Revoke button, so two tokens with one name are told apart", async () => {
		await renderApp(PAGE, {
			db: {
				agents,
				tokens: [token("k1", "a1", "CI"), token("k2", "a2", "CI")],
			},
		});
		const notice = await screen.findByRole("region", { name: NOTICE });
		expect(
			within(notice).getByRole("button", { name: "Revocar CI de Robo" }),
		).toBeInTheDocument();
		expect(
			within(notice).getByRole("button", { name: "Revocar CI de Lupa" }),
		).toBeInTheDocument();
	});

	it("says so, with a retry, when the list cannot be loaded: it never just goes away", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: {
				agents,
				tokens: [token("k1", "a1", "Server box")],
				failures: {
					"GET /workspaces/w1/agent-tokens/unattributed": {
						status: 500,
						code: "internal",
						message: "Algo salió mal",
					},
				},
			},
		});
		const notice = await screen.findByRole("region", { name: NOTICE });
		expect(
			await within(notice).findByText(
				"No pudimos comprobar si hay tokens de agentes sin creador registrado.",
			),
		).toBeInTheDocument();
		delete db.failures["GET /workspaces/w1/agent-tokens/unattributed"];
		await user.click(
			within(notice).getByRole("button", { name: "Reintentar" }),
		);
		expect(await within(notice).findByText("Server box")).toBeInTheDocument();
	});

	it("revokes one after the usual confirmation, and the count follows", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: {
				agents,
				tokens: [token("k1", "a1", "Server box"), token("k2", "a2", "Laptop")],
			},
		});
		const notice = await screen.findByRole("region", { name: NOTICE });
		await user.click(
			within(notice).getByRole("button", {
				name: "Revocar Server box de Robo",
			}),
		);
		const dialog = await screen.findByRole("dialog");
		expect(dialog).toHaveTextContent("¿Revocar el token «Server box»?");
		await user.click(within(dialog).getByRole("button", { name: "Revocar" }));
		await waitFor(() =>
			expect(screen.getByRole("region", { name: NOTICE })).toHaveTextContent(
				"1 token de agente se creó antes de que Ocicat registrara quién lo hizo. Si lo hizo una persona que desactivaste, revócalo.",
			),
		);
		expect(db.tokens.find((t) => t.id === "k1")?.revokedAt).not.toBeNull();
		expect(db.tokens.find((t) => t.id === "k2")?.revokedAt).toBeNull();
		expect(db.calls.some((c) => c.path === "/agents/a1/tokens/k1")).toBe(true);
	});

	it("revokes all of them after a confirmation that says what the agents lose, and goes away", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: {
				agents,
				tokens: [
					token("k1", "a1", "Server box"),
					token("k2", "a2", "Laptop"),
					token("k3", "a1", "Known", { createdBy: "u1" }),
				],
			},
		});
		const notice = await screen.findByRole("region", { name: NOTICE });
		await user.click(
			within(notice).getByRole("button", { name: "Revocar todos estos" }),
		);
		const dialog = await screen.findByRole("dialog");
		expect(dialog).toHaveTextContent("¿Revocar estos 2 tokens?");
		expect(dialog).toHaveTextContent(
			"Sus agentes pierden el acceso hasta que alguien les cree un token nuevo.",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Revocar todos" }),
		);
		await waitFor(() =>
			expect(
				screen.queryByRole("region", { name: NOTICE }),
			).not.toBeInTheDocument(),
		);
		expect(
			db.tokens.filter((t) => t.revokedAt !== null).map((t) => t.id),
		).toEqual(["k1", "k2"]);
	});

	it("keeps the dialog open and says so when one of them cannot be revoked", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: {
				agents,
				tokens: [token("k1", "a1", "Server box"), token("k2", "a2", "Laptop")],
				failures: {
					"DELETE /agents/a2/tokens/x": {
						status: 500,
						code: "internal",
						message: "Algo salió mal",
					},
				},
			},
		});
		const notice = await screen.findByRole("region", { name: NOTICE });
		await user.click(
			within(notice).getByRole("button", { name: "Revocar todos estos" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Revocar todos" }),
		);
		expect(
			await within(dialog).findByText(
				"No se pudieron revocar todos los tokens. Vuelve a intentarlo.",
			),
		).toBeInTheDocument();
		expect(db.tokens.find((t) => t.id === "k1")?.revokedAt).not.toBeNull();
		expect(db.tokens.find((t) => t.id === "k2")?.revokedAt).toBeNull();
		// The dialog now covers only what is left, and trying again asks only for that.
		await waitFor(() =>
			expect(dialog).toHaveTextContent("¿Revocar este token?"),
		);
		delete db.failures["DELETE /agents/a2/tokens/x"];
		await user.click(
			within(dialog).getByRole("button", { name: "Revocar todos" }),
		);
		await waitFor(() =>
			expect(db.tokens.find((t) => t.id === "k2")?.revokedAt).not.toBeNull(),
		);
		expect(
			db.calls.filter((c) => c.path === "/agents/a1/tokens/k1"),
		).toHaveLength(1);
	});
});
