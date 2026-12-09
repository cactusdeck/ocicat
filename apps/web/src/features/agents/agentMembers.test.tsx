import { MutationCache } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FakeAgent } from "../../testing/agentHandlers";
import { makeMember, makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { tokenLabel } from "./connect";

const PAGE = "/w/acme/settings/agent-members";

const robo = (over: Partial<FakeAgent> = {}): FakeAgent => ({
	id: "a1",
	workspaceId: "w1",
	name: "Robo",
	avatarUrl: null,
	avatarColor: "violet",
	createdAt: 1_700_000_000_000,
	disabled: false,
	webhook: null,
	failures: 0,
	...over,
});

describe("agent members: who sees the page", () => {
	it("has a tab for admins", async () => {
		await renderApp("/w/acme/settings/members");
		expect(
			await screen.findByRole("link", { name: "Miembros agente" }),
		).toBeInTheDocument();
	});

	it("is not for a member: no tab, and the address leads to the members list", async () => {
		const ana = makeUser();
		const beto = makeUser({ id: "u2", name: "Beto Ruiz", email: "b@x.com" });
		const { path } = await renderApp(PAGE, {
			db: {
				session: "u2",
				members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
			},
		});
		await waitFor(() => expect(path()).toBe("/w/acme/settings/members"));
		expect(
			screen.queryByRole("link", { name: "Miembros agente" }),
		).not.toBeInTheDocument();
	});

	it("is not for a guest either", async () => {
		const ana = makeUser();
		const gus = makeUser({ id: "u3", name: "Gus", email: "g@x.com" });
		const { path } = await renderApp(PAGE, {
			db: {
				session: "u3",
				users: [ana, gus],
				members: { w1: [makeMember(ana, "admin"), makeMember(gus, "guest")] },
			},
		});
		await waitFor(() => expect(path()).toBe("/settings/profile"));
	});
});

describe("agent members: create and manage", () => {
	it("creates an agent with a name and a colour, then makes its token", async () => {
		const { user, db } = await renderApp(PAGE);
		await user.click(
			await screen.findByRole("button", { name: "Nuevo agente" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(within(dialog).getByLabelText(/Nombre/), "Revisor");
		await user.click(within(dialog).getByRole("radio", { name: "Violeta" }));
		await user.click(
			within(dialog).getByRole("button", { name: "Crear agente" }),
		);
		expect(
			await screen.findByRole("button", { name: "Administrar Revisor" }),
		).toBeInTheDocument();
		expect(db.agents[0]).toMatchObject({
			name: "Revisor",
			avatarColor: "violet",
		});
		expect(
			db.calls.find((c) => c.path === "/workspaces/w1/agents")?.body,
		).toEqual({ name: "Revisor", avatarColor: "violet", projectIds: [] });

		// The panel opened by itself: make its token.
		await user.click(
			await screen.findByRole("button", { name: "Crear token" }),
		);
		const tokenDialog = await screen.findByRole("dialog");
		await user.type(within(tokenDialog).getByLabelText(/Nombre/), "CI");
		await user.click(
			within(tokenDialog).getByRole("button", { name: "Crear token" }),
		);
		const secret = await screen.findByText(
			/^ocicat_pat_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/,
		);
		expect(secret).toBeInTheDocument();
		expect(db.tokens[0]?.userId).toBe(db.agents[0]?.id);
		// The agent's token never shows in the signed-in person's own list.
		expect(
			db.calls.some((c) => c.path === `/agents/${db.agents[0]?.id}/tokens`),
		).toBe(true);
	});

	it("edits name and colour", async () => {
		const { user, db } = await renderApp(PAGE, { db: { agents: [robo()] } });
		await user.click(
			await screen.findByRole("button", { name: "Editar Robo" }),
		);
		const dialog = await screen.findByRole("dialog");
		const name = within(dialog).getByLabelText(/Nombre/);
		await user.clear(name);
		await user.type(name, "Robo 2");
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		expect(await screen.findByText("Robo 2")).toBeInTheDocument();
		expect(db.agents[0]?.name).toBe("Robo 2");
	});

	it("disables after a confirmation, and enables again", async () => {
		const { user, db } = await renderApp(PAGE, { db: { agents: [robo()] } });
		await user.click(
			await screen.findByRole("button", { name: "Desactivar Robo" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Desactivar" }),
		);
		expect(await screen.findByText("Desactivado")).toBeInTheDocument();
		expect(db.agents[0]?.disabled).toBe(true);
		await user.click(screen.getByRole("button", { name: "Activar Robo" }));
		await waitFor(() => expect(db.agents[0]?.disabled).toBe(false));
	});

	it("shows an agent token's prefix and revokes it", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: {
				agents: [robo()],
				tokens: [
					{
						id: "k9",
						userId: "a1",
						workspaceId: "w1",
						name: "Server box",
						prefix: "AbCd1234",
						scope: "write",
						projectIds: null,
						createdAt: 1_700_000_000_000,
						lastUsedAt: null,
						expiresAt: null,
						revokedAt: null,
						clientName: null,
						kind: "pat",
					},
				],
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Administrar Robo" }),
		);
		expect(
			await screen.findByText("ocicat_pat_AbCd1234_…"),
		).toBeInTheDocument();
		await user.click(
			screen.getByRole("button", { name: "Revocar Server box" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Revocar" }));
		await waitFor(() => expect(db.tokens[0]?.revokedAt).not.toBeNull());
	});
});

describe("agent members: webhook", () => {
	/** Ana runs the installation unless told otherwise: only then may she set "local network". */
	const open = async (agent = robo(), instanceAdmin = true) => {
		const view = await renderApp(PAGE, {
			db: {
				agents: [agent],
				users: [makeUser({ isInstanceAdmin: instanceAdmin })],
			},
		});
		await view.user.click(
			await screen.findByRole("button", { name: "Administrar Robo" }),
		);
		return view;
	};

	it("saves the address with the 'local network' mark and shows the secret once", async () => {
		const { user, db } = await open();
		await user.type(
			await screen.findByLabelText("Dirección del webhook"),
			"http://127.0.0.1:9000/hook",
		);
		await user.click(screen.getByRole("checkbox", { name: /Red local/ }));
		await user.click(screen.getByRole("button", { name: "Guardar webhook" }));
		expect(await screen.findByText(/^whsec_/)).toBeInTheDocument();
		expect(db.agents[0]?.webhook).toMatchObject({
			url: "http://127.0.0.1:9000/hook",
			allowPrivate: true,
		});
		await user.click(
			screen.getByRole("button", { name: "Ya copié el secreto" }),
		);
		expect(screen.queryByText(/^whsec_/)).not.toBeInTheDocument();
	});

	it("shows the server's refusal of a bad address", async () => {
		const { user, db } = await open();
		db.failures["PUT /agents/a1/webhook"] = {
			status: 422,
			code: "validation",
			message: "Use an http or https address without credentials",
			details: { field: "url" },
		};
		await user.type(
			await screen.findByLabelText("Dirección del webhook"),
			"http://10.0.0.5/x",
		);
		await user.click(screen.getByRole("button", { name: "Guardar webhook" }));
		expect(
			await screen.findByText(
				"Use an http or https address without credentials",
			),
		).toBeInTheDocument();
	});

	it("refuses a private address without the mark when saving, in words of the interface (final wave I4)", async () => {
		const { user, db } = await open();
		await user.type(
			await screen.findByLabelText("Dirección del webhook"),
			"https://10.0.0.5:8080/hook",
		);
		await user.click(screen.getByRole("button", { name: "Guardar webhook" }));
		expect(
			await screen.findByText(
				"Es una dirección de red privada: marca «Red local» para usarla.",
			),
		).toBeInTheDocument();
		expect(db.agents[0]?.webhook).toBeNull();
		expect(screen.getByLabelText("Dirección del webhook")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
	});

	it("a workspace admin who does not run the installation gets one generic refusal for a private address (N1)", async () => {
		const { user, db } = await open(robo(), false);
		await user.type(
			await screen.findByLabelText("Dirección del webhook"),
			"https://10.0.0.5:8080/hook",
		);
		await user.click(screen.getByRole("button", { name: "Guardar webhook" }));
		expect(
			await screen.findByText("No se puede usar esa dirección."),
		).toBeInTheDocument();
		expect(screen.queryByText(/red privada/)).not.toBeInTheDocument();
		expect(db.agents[0]?.webhook).toBeNull();
		expect(screen.getByLabelText("Dirección del webhook")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
	});

	it("a workspace admin who does not run the installation is told the mark is not theirs (final wave I2)", async () => {
		const { user, db } = await open(robo(), false);
		await user.type(
			await screen.findByLabelText("Dirección del webhook"),
			"http://10.0.0.5:8080/hook",
		);
		await user.click(screen.getByRole("checkbox", { name: /Red local/ }));
		await user.click(screen.getByRole("button", { name: "Guardar webhook" }));
		expect(
			await screen.findByText(
				"Solo quien administra la instalación puede marcar una dirección como red local.",
			),
		).toBeInTheDocument();
		expect(db.agents[0]?.webhook).toBeNull();
	});

	it("an address nothing answered shows the last status, with no extra note", async () => {
		await open(
			robo({
				webhook: {
					url: "https://agent.example.com/x",
					allowPrivate: false,
					lastStatus: 0,
					lastAt: 1_700_000_000_000,
					paused: null,
				},
			}),
		);
		expect(await screen.findByText(/sin respuesta/)).toBeInTheDocument();
		expect(screen.queryByRole("note")).not.toBeInTheDocument();
	});

	it("resumes after 10 failures and tells to rotate when the secret is lost", async () => {
		const { user, db } = await open(
			robo({
				webhook: {
					url: "https://a.example.com/x",
					allowPrivate: false,
					lastStatus: 500,
					lastAt: 1_700_000_000_000,
					paused: "failures",
				},
			}),
		);
		expect(
			await screen.findByText("En pausa tras 10 fallos seguidos."),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Reanudar" }));
		await waitFor(() => expect(db.agents[0]?.webhook?.paused).toBeNull());
		expect(db.calls.at(-1)?.body).toEqual({
			url: "https://a.example.com/x",
			resume: true,
		});
	});

	it("says to rotate the secret when it can no longer be read", async () => {
		await open(
			robo({
				webhook: {
					url: "https://a.example.com/x",
					allowPrivate: false,
					lastStatus: null,
					lastAt: null,
					paused: "secret",
				},
			}),
		);
		expect(
			await screen.findByText(/Rota el secreto para reanudar/),
		).toBeInTheDocument();
	});
});

describe("agent members: accessibility and language", () => {
	it("has no axe violations with an agent panel open", async () => {
		const { user } = await renderApp(PAGE, { db: { agents: [robo()] } });
		await user.click(
			await screen.findByRole("button", { name: "Administrar Robo" }),
		);
		await screen.findByLabelText("Dirección del webhook");
		await expectNoA11yViolations();
	});

	it("speaks English", async () => {
		await renderApp(PAGE, {
			locale: "en",
			db: {
				agents: [robo()],
				users: [makeUser({ locale: "en" })],
			},
		});
		expect(
			await screen.findByRole("button", { name: "New agent" }),
		).toBeInTheDocument();
		expect(
			await screen.findByRole("button", { name: "Manage Robo" }),
		).toBeInTheDocument();
	});
});

describe("token labels", () => {
	it("shows the client name for an OAuth authorization, the prefix for a personal token", () => {
		const base = {
			prefix: "AbCd1234",
			name: "Claude",
			clientName: "Claude Desktop",
		};
		expect(tokenLabel({ ...base, kind: "oauth" })).toBe("Claude Desktop");
		expect(tokenLabel({ ...base, clientName: null, kind: "oauth" })).toBe(
			"Claude",
		);
		expect(tokenLabel({ ...base, kind: "pat" })).toBe("ocicat_pat_AbCd1234_…");
	});

	it("the token list shows an OAuth row by client, with no 'expires' line", async () => {
		await renderApp("/w/acme/settings/agents", {
			db: {
				tokens: [
					{
						id: "o1",
						userId: "u1",
						workspaceId: "w1",
						name: "Claude Desktop",
						prefix: "ZzZz9999",
						scope: "read",
						projectIds: null,
						createdAt: 1_700_000_000_000,
						lastUsedAt: null,
						expiresAt: 1_700_003_600_000,
						revokedAt: null,
						clientName: "Claude Desktop",
						kind: "oauth",
					},
				],
			},
		});
		const list = await screen.findByRole("list", { name: "Tus tokens" });
		expect(within(list).queryByText(/ocicat_pat_/)).not.toBeInTheDocument();
		expect(
			(await within(list).findAllByText("Claude Desktop")).length,
		).toBeGreaterThan(0);
		expect(within(list).queryByText("Caducado")).not.toBeInTheDocument();
		expect(within(list).queryByText(/caduca el/)).not.toBeInTheDocument();
	});
});

describe("agents in people lists", () => {
	it("an agent member shows a bot icon instead of initials in the members list", async () => {
		const ana = makeUser();
		const bot = makeUser({
			id: "a1",
			kind: "agent",
			name: "Robo",
			email: null,
		});
		await renderApp("/w/acme/settings/members", {
			db: {
				users: [ana, bot],
				members: { w1: [makeMember(ana, "admin"), makeMember(bot, "member")] },
			},
		});
		const avatar = await screen.findByRole("img", { name: /^Robo/ });
		expect(avatar).toHaveAttribute("data-agent");
		expect(avatar).not.toHaveTextContent("R");
	});
});

const agentToken = (id: string, name: string) => ({
	id,
	userId: "a1",
	workspaceId: "w1",
	name,
	prefix: `Pref${id}ab`.slice(0, 8),
	scope: "write" as const,
	projectIds: null,
	createdAt: 1_700_000_000_000,
	lastUsedAt: null,
	expiresAt: null,
	revokedAt: null,
	clientName: null,
	kind: "pat" as const,
});

describe("round 1: an agent's token list", () => {
	it("does not show an old revoke error when the dialog opens for another token", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: {
				agents: [robo()],
				tokens: [agentToken("k1", "One"), agentToken("k2", "Two")],
			},
		});
		db.failures["DELETE /agents/a1/tokens/x"] = {
			status: 500,
			code: "internal",
			message: "Something failed on the server",
		};
		await user.click(
			await screen.findByRole("button", { name: "Administrar Robo" }),
		);
		await user.click(
			await screen.findByRole("button", { name: "Revocar One" }),
		);
		let dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Revocar" }));
		expect(
			await within(dialog).findByText("Something failed on the server"),
		).toBeInTheDocument();
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await user.click(screen.getByRole("button", { name: "Revocar Two" }));
		dialog = await screen.findByRole("dialog");
		expect(
			within(dialog).queryByText("Something failed on the server"),
		).toBeNull();
	});

	it("reloads the list when the revoke fails because the token is already gone", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: { agents: [robo()], tokens: [agentToken("k1", "One")] },
		});
		await user.click(
			await screen.findByRole("button", { name: "Administrar Robo" }),
		);
		await screen.findByText("One");
		db.failures["DELETE /agents/a1/tokens/x"] = {
			status: 404,
			code: "not_found",
			message: "No encontramos ese token",
		};
		const row = db.tokens[0];
		if (row) row.revokedAt = Date.now();
		await user.click(screen.getByRole("button", { name: "Revocar One" }));
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Revocar",
			}),
		);
		await waitFor(() => expect(screen.queryByText("One")).toBeNull());
	});
});

describe("round 1: webhook secrets and focus", () => {
	const open = async (agent = robo(), over = {}) => {
		const view = await renderApp(PAGE, { db: { agents: [agent], ...over } });
		await view.user.click(
			await screen.findByRole("button", { name: "Administrar Robo" }),
		);
		return view;
	};
	const hooked = () =>
		robo({
			webhook: {
				url: "https://a.example.com/x",
				allowPrivate: false,
				lastStatus: 200,
				lastAt: 1_700_000_000_000,
				paused: null,
			},
		});

	it("rotating shows a new secret once and keeps the address", async () => {
		const { user, db } = await open(hooked());
		await user.click(
			await screen.findByRole("button", { name: "Rotar secreto" }),
		);
		expect(await screen.findByText(/^whsec_/)).toBeInTheDocument();
		expect(db.calls.at(-1)?.body).toEqual({
			url: "https://a.example.com/x",
			rotateSecret: true,
		});
		expect(db.agents[0]?.webhook?.url).toBe("https://a.example.com/x");
	});

	it("removing clears the address and sends url null", async () => {
		const { user, db } = await open(hooked());
		await user.click(
			await screen.findByRole("button", { name: "Quitar webhook" }),
		);
		await waitFor(() => expect(db.agents[0]?.webhook).toBeNull());
		expect(db.calls.at(-1)?.body).toEqual({ url: null });
		expect(screen.getByLabelText("Dirección del webhook")).toHaveValue("");
		expect(screen.queryByRole("button", { name: "Quitar webhook" })).toBeNull();
	});

	it("the webhook secret is not left in the mutation cache", async () => {
		const caches = new Set<MutationCache>();
		const build = MutationCache.prototype.build;
		vi.spyOn(MutationCache.prototype, "build").mockImplementation(function (
			this: MutationCache,
			...args: Parameters<MutationCache["build"]>
		) {
			caches.add(this);
			return build.apply(this, args);
		} as MutationCache["build"]);
		const { user } = await open();
		await user.type(
			await screen.findByLabelText("Dirección del webhook"),
			"https://a.example.com/hook",
		);
		await user.click(screen.getByRole("button", { name: "Guardar webhook" }));
		expect(await screen.findByText(/^whsec_/)).toBeInTheDocument();
		const held = [...caches]
			.flatMap((c) => c.getAll())
			.filter((m) => JSON.stringify(m.state.data ?? null).includes("whsec_"));
		expect(held).toEqual([]);
		vi.restoreAllMocks();
	});

	it("cancelling the token dialog returns focus to its opener, not to an older secret", async () => {
		const { user } = await open();
		const make = async (name: string) => {
			await user.click(
				(
					await screen.findAllByRole("button", { name: "Crear token" })
				)[0] as HTMLElement,
			);
			const dialog = await screen.findByRole("dialog");
			await user.type(within(dialog).getByLabelText(/Nombre/), name);
			await user.click(
				within(dialog).getByRole("button", { name: "Crear token" }),
			);
			await screen.findByText(/^ocicat_pat_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/);
		};
		await make("First");
		const opener = screen.getByRole("button", { name: "Crear token" });
		await user.click(opener);
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(opener).toHaveFocus());
	});
});

describe("round 1: the agent's own 'Probar conexión'", () => {
	it("shows the agent's recent MCP sessions in its panel", async () => {
		const { user } = await renderApp(PAGE, {
			db: {
				agents: [robo()],
				mcpSessions: [
					{
						id: "s1",
						userId: "a1",
						workspaceId: "w1",
						clientName: "Claude Code",
						startedAt: 1_700_000_000_000,
						lastCallAt: 1_700_000_100_000,
						tools: ["list_projects"],
					},
				],
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Administrar Robo" }),
		);
		expect(await screen.findByText("Claude Code")).toBeInTheDocument();
		expect(screen.getByText(/Funciona/)).toBeInTheDocument();
	});

	it("says there are no recent connections yet", async () => {
		const { user } = await renderApp(PAGE, { db: { agents: [robo()] } });
		await user.click(
			await screen.findByRole("button", { name: "Administrar Robo" }),
		);
		expect(
			await screen.findByText("Aún no hay conexiones recientes."),
		).toBeInTheDocument();
	});
});
