import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMember, makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const URL_MCP = `${window.location.origin}/mcp`;
const PAGE = "/w/acme/settings/agents";
const SECRET = /^pulso_pat_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/;

const openTab = async (
	user: Awaited<ReturnType<typeof renderApp>>["user"],
	name: string,
) => user.click(await screen.findByRole("tab", { name }));

describe("the MCP address", () => {
	it("is this installation's own, with a copy button", async () => {
		const { user } = await renderApp(PAGE);
		const field = await screen.findByRole("textbox", {
			name: "Dirección del MCP",
		});
		expect(field).toHaveValue(URL_MCP);
		expect(field).toHaveAttribute("readonly");
		await user.click(screen.getByRole("button", { name: "Copiar" }));
		expect(await screen.findByText("Enlace copiado")).toBeInTheDocument();
	});

	it("is the one pulso.json publishes, whatever origin the page is on", async () => {
		await renderApp(PAGE, {
			db: {
				mcp: { url: "https://tablero.example.com/mcp", requiresHttps: true },
			},
		});
		const field = await screen.findByRole("textbox", {
			name: "Dirección del MCP",
		});
		expect(field).toHaveValue("https://tablero.example.com/mcp");
		expect(window.location.origin).not.toBe("https://tablero.example.com");
		expect(screen.queryByRole("note")).toBeNull();
	});

	it("warns that localhost does not work with claude.ai", async () => {
		await renderApp(PAGE);
		expect(await screen.findByRole("note")).toHaveTextContent(
			"localhost no funciona con claude.ai",
		);
	});
});

describe("one tab per client", () => {
	it("claude.ai and Claude Desktop: paste the address as a connector", async () => {
		await renderApp(PAGE);
		const panel = await screen.findByRole("tabpanel");
		expect(
			within(panel).getByText(
				/Ajustes → Conectores → Añadir conector personalizado/,
			),
		).toBeInTheDocument();
	});

	it("Claude Code: a ready command", async () => {
		const { user } = await renderApp(PAGE);
		await openTab(user, "Claude Code");
		expect(
			await screen.findByText(
				`claude mcp add --transport http pulso ${URL_MCP}`,
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Copiar comando" }),
		).toBeInTheDocument();
	});

	it("Cursor: an install link and the JSON block", async () => {
		const { user } = await renderApp(PAGE);
		await openTab(user, "Cursor");
		const link = await screen.findByRole("link", {
			name: "Instalar en Cursor",
		});
		const href = link.getAttribute("href") ?? "";
		expect(
			href.startsWith(
				"cursor://anysphere.cursor-deeplink/mcp/install?name=pulso&config=",
			),
		).toBe(true);
		const config = JSON.parse(
			atob(decodeURIComponent(href.split("config=")[1] ?? "")),
		);
		expect(config).toEqual({ url: URL_MCP });
		expect(screen.getByText(/"mcpServers"/)).toBeInTheDocument();
	});

	it("VS Code: an install link and the JSON block", async () => {
		const { user } = await renderApp(PAGE);
		await openTab(user, "VS Code");
		const link = await screen.findByRole("link", {
			name: "Instalar en VS Code",
		});
		const href = link.getAttribute("href") ?? "";
		expect(href.startsWith("vscode:mcp/install?")).toBe(true);
		expect(
			JSON.parse(decodeURIComponent(href.slice("vscode:mcp/install?".length))),
		).toEqual({
			name: "pulso",
			type: "http",
			url: URL_MCP,
		});
		expect(screen.getByText(/"servers"/)).toBeInTheDocument();
	});

	it("Windsurf: the JSON block", async () => {
		const { user } = await renderApp(PAGE);
		await openTab(user, "Windsurf");
		expect(await screen.findByText(/"serverUrl"/)).toBeInTheDocument();
	});

	it("Other client: address, token header and the stdio bridge", async () => {
		const { user } = await renderApp(PAGE);
		await openTab(user, "Otro cliente");
		expect(
			await screen.findByText(
				`PULSO_TOKEN=<TU_TOKEN> npx @cactusdeck/pulso-mcp --url ${URL_MCP}`,
			),
		).toBeInTheDocument();
		expect(
			screen.getByText("Authorization: Bearer <TU_TOKEN>"),
		).toBeInTheDocument();
	});

	it("tabs move with the arrow keys", async () => {
		const { user } = await renderApp(PAGE);
		const first = await screen.findByRole("tab", {
			name: "claude.ai y Claude Desktop",
		});
		first.focus();
		await user.keyboard("{ArrowRight}");
		expect(screen.getByRole("tab", { name: "Claude Code" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
	});
});

async function createToken(
	user: Awaited<ReturnType<typeof renderApp>>["user"],
	name = "Portátil",
) {
	await user.click(await screen.findByRole("button", { name: "Crear token" }));
	const dialog = await screen.findByRole("dialog");
	await user.type(
		within(dialog).getByRole("textbox", { name: "Nombre" }),
		name,
	);
	await user.click(within(dialog).getByRole("button", { name: "Crear token" }));
}

describe("creating a token", () => {
	it("sends name, scope, projects and expiry", async () => {
		const { user, db } = await renderApp(PAGE);
		await user.click(
			await screen.findByRole("button", { name: "Crear token" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"CI",
		);
		await user.click(
			within(dialog).getByRole("radio", { name: /Lectura y escritura/ }),
		);
		await user.click(
			within(dialog).getByRole("radio", { name: "Solo algunos proyectos" }),
		);
		await user.click(within(dialog).getByRole("button", { name: "Proyectos" }));
		await user.click(
			await screen.findByRole("checkbox", { name: /Operaciones/ }),
		);
		await user.keyboard("{Escape}");
		await user.click(
			within(screen.getByRole("dialog")).getByRole("combobox", {
				name: "Caduca",
			}),
		);
		await user.click(await screen.findByRole("option", { name: "30 días" }));
		await user.click(
			within(screen.getByRole("dialog")).getByRole("button", {
				name: "Crear token",
			}),
		);
		await screen.findByText(SECRET);
		expect(db.tokens[0]).toMatchObject({
			name: "CI",
			scope: "write",
			projectIds: ["p2"],
		});
		expect(db.tokens[0]?.expiresAt).not.toBeNull();
	});

	it("shows the secret once, puts it in the config blocks, and forgets it when dismissed", async () => {
		const { user, db } = await renderApp(PAGE);
		await createToken(user);
		const secret = (await screen.findByText(SECRET)).textContent ?? "";
		expect(secret).toMatch(/^pulso_pat_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/);
		// The blocks now carry it.
		await openTab(user, "Claude Code");
		expect(
			await screen.findByText(
				`claude mcp add --transport http pulso ${URL_MCP} --header "Authorization: Bearer ${secret}"`,
			),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Ya lo copié" }));
		expect(screen.queryByText(secret)).toBeNull();
		expect(
			screen.getByText(`claude mcp add --transport http pulso ${URL_MCP}`),
		).toBeInTheDocument();
		// The list only knows the prefix.
		const row = (await screen.findByText("Portátil")).closest(
			"li",
		) as HTMLElement;
		expect(within(row).getByText(/pulso_pat_/)).toHaveTextContent(
			`pulso_pat_${db.tokens[0]?.prefix}_…`,
		);
		expect(document.body.textContent).not.toContain(secret);
	});

	it("shows a server refusal inside the dialog and keeps what was typed", async () => {
		const { user } = await renderApp(PAGE, {
			db: {
				failures: {
					"POST /workspaces/w1/tokens": {
						status: 409,
						code: "conflict",
						message: "Ya tienes 50 tokens activos; revoca alguno",
					},
				},
			},
		});
		await createToken(user);
		const dialog = await screen.findByRole("dialog");
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"Ya tienes 50 tokens activos",
		);
		expect(within(dialog).getByRole("textbox", { name: "Nombre" })).toHaveValue(
			"Portátil",
		);
	});

	it("asks for a name", async () => {
		const { user, db } = await renderApp(PAGE);
		await user.click(
			await screen.findByRole("button", { name: "Crear token" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear token" }),
		);
		expect(
			await within(dialog).findByText(/obligatorio|válido/i),
		).toBeInTheDocument();
		expect(db.tokens).toHaveLength(0);
	});
});

describe("the token list", () => {
	const seed = () => ({
		tokens: [
			{
				id: "k1",
				userId: "u1",
				workspaceId: "w1",
				name: "Portátil",
				prefix: "AbCd1234",
				scope: "read" as const,
				projectIds: null,
				createdAt: 1_700_000_000_000,
				lastUsedAt: 1_700_100_000_000,
				expiresAt: null,
				revokedAt: null,
				clientName: "Claude Code",
				kind: "pat" as const,
			},
			{
				id: "k2",
				userId: "u1",
				workspaceId: "w1",
				name: "Viejo",
				prefix: "ZzZz9999",
				scope: "write" as const,
				projectIds: null,
				createdAt: 1_600_000_000_000,
				lastUsedAt: null,
				expiresAt: null,
				revokedAt: 1_650_000_000_000,
				clientName: null,
				kind: "pat" as const,
			},
		],
	});

	it("shows last use and client, and leaves revoked tokens out", async () => {
		await renderApp(PAGE, { db: seed() });
		const row = (await screen.findByText("Portátil")).closest(
			"li",
		) as HTMLElement;
		expect(within(row).getByText(/Claude Code/)).toBeInTheDocument();
		expect(within(row).getByText(/Último uso/)).toBeInTheDocument();
		expect(within(row).getByText("Lectura")).toBeInTheDocument();
		expect(screen.queryByText("Viejo")).toBeNull();
	});

	it("says when nothing has used a token yet", async () => {
		const db = seed();
		db.tokens[0] = {
			...db.tokens[0],
			lastUsedAt: null,
			clientName: null,
		} as never;
		await renderApp(PAGE, { db });
		expect(await screen.findByText(/Sin usar todavía/)).toBeInTheDocument();
	});

	it("revokes only after a confirmation that names the token", async () => {
		const { user, db } = await renderApp(PAGE, { db: seed() });
		await user.click(
			await screen.findByRole("button", { name: "Revocar Portátil" }),
		);
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText(/Portátil/)).toBeInTheDocument();
		expect(db.tokens[0]?.revokedAt).toBeNull();
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		expect(db.tokens[0]?.revokedAt).toBeNull();
		await user.click(screen.getByRole("button", { name: "Revocar Portátil" }));
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Revocar",
			}),
		);
		await waitFor(() => expect(db.tokens[0]?.revokedAt).not.toBeNull());
		await waitFor(() => expect(screen.queryByText("Portátil")).toBeNull());
		expect(document.activeElement).toBe(document.querySelector("main h1"));
	});

	it("has no accessibility violations", async () => {
		await renderApp(PAGE, { db: seed() });
		await screen.findByText("Portátil");
		await expectNoA11yViolations();
	});
});

describe("test the connection", () => {
	it("shows a session that arrives through the live channel", async () => {
		const rt = installRealtime();
		const { db } = await renderApp(PAGE);
		expect(
			await screen.findByText(/Aún no hay conexiones/),
		).toBeInTheDocument();
		db.mcpSessions.push({
			id: "s1",
			userId: "u1",
			workspaceId: "w1",
			clientName: "Claude Code",
			startedAt: Date.now(),
			lastCallAt: null,
			tools: [],
		});
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event({ type: "mcp", workspaceId: "w1", at: 1 });
		});
		const row = (
			await screen.findByText("Claude Code", { selector: "li *" })
		).closest("li") as HTMLElement;
		expect(
			within(row).getByText(/Conectado, sin usar herramientas/),
		).toBeInTheDocument();
		// The first call is the "it works" signal.
		db.mcpSessions[0] = {
			...db.mcpSessions[0],
			lastCallAt: Date.now(),
			tools: ["search_issues"],
		} as never;
		await act(async () => rt.event({ type: "mcp", workspaceId: "w1", at: 2 }));
		expect(await screen.findByText(/search_issues/)).toBeInTheDocument();
		expect(screen.getByText(/Funciona/)).toBeInTheDocument();
	});

	it("can ask again by hand", async () => {
		const { user, db } = await renderApp(PAGE);
		await screen.findByText(/Aún no hay conexiones/);
		db.mcpSessions.push({
			id: "s1",
			userId: "u1",
			workspaceId: "w1",
			clientName: null,
			startedAt: Date.now(),
			lastCallAt: Date.now(),
			tools: ["get_issue"],
		});
		await user.click(screen.getByRole("button", { name: "Probar conexión" }));
		expect(await screen.findByText(/get_issue/)).toBeInTheDocument();
	});
});

describe("the page", () => {
	it("is in the settings bar, in English too", async () => {
		await renderApp(PAGE, {
			locale: "en",
			db: { users: [makeUser({ locale: "en" })] },
		});
		expect(
			await screen.findByRole("link", { name: "Agents & MCP" }),
		).toHaveAttribute("aria-current", "page");
		expect(
			await screen.findByRole("textbox", { name: "MCP address" }),
		).toBeInTheDocument();
	});

	it("has no accessibility violations", async () => {
		await renderApp(PAGE);
		await screen.findByRole("textbox", { name: "Dirección del MCP" });
		await expectNoA11yViolations();
	});
});

describe("who sees it", () => {
	it("a guest does not get the tab and is sent to the profile", async () => {
		const beto = makeUser({
			id: "u2",
			name: "Beto Ruiz",
			email: "beto@example.com",
		});
		const { path } = await renderApp(PAGE, {
			db: {
				session: "u2",
				users: [ana, beto],
				members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
			},
		});
		await waitFor(() => expect(path()).toBe("/settings/profile"));
		expect(screen.queryByRole("link", { name: "Agentes y MCP" })).toBeNull();
	});
});
