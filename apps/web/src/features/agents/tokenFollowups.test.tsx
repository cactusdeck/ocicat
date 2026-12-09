import { MutationCache } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../../testing/render";
import {
	bridgeCommand,
	claudeCodeCommand,
	cursorJson,
	cursorLink,
	vscodeJson,
	vscodeLink,
	windsurfJson,
} from "./connect";

const PAGE = "/w/acme/settings/agents";
const SECRET_RE = /^ocicat_pat_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/;
const URL_MCP = `${window.location.origin}/mcp`;

afterEach(() => vi.restoreAllMocks());

const seedToken = (over = {}) => ({
	id: "k1",
	userId: "u1",
	workspaceId: "w1",
	name: "Laptop",
	prefix: "AbCd1234",
	scope: "read" as const,
	projectIds: null,
	createdAt: 1_700_000_000_000,
	lastUsedAt: null,
	expiresAt: null,
	revokedAt: null,
	clientName: null,
	kind: "pat" as const,
	...over,
});

describe("create token dialog: 'only some projects' with none picked", () => {
	it("is stopped before sending, with the localized message", async () => {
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
			within(dialog).getByRole("radio", { name: "Solo algunos proyectos" }),
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear token" }),
		);
		expect(
			await within(dialog).findByText(
				"Elige al menos un proyecto, o deja todos.",
			),
		).toBeInTheDocument();
		expect(db.calls.filter((c) => c.method === "POST")).toEqual([]);
	});
});

describe("the created secret", () => {
	it("is not left in the mutation cache once handed over", async () => {
		const caches = new Set<MutationCache>();
		const build = MutationCache.prototype.build;
		vi.spyOn(MutationCache.prototype, "build").mockImplementation(function (
			this: MutationCache,
			...args: Parameters<MutationCache["build"]>
		) {
			caches.add(this);
			return build.apply(this, args);
		} as MutationCache["build"]);
		const { user } = await renderApp(PAGE);
		await user.click(
			await screen.findByRole("button", { name: "Crear token" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"CI",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear token" }),
		);
		await screen.findByText(SECRET_RE);
		await user.click(screen.getByRole("button", { name: "Ya lo copié" }));
		await waitFor(() => {
			const held = [...caches]
				.flatMap((c) => c.getAll())
				.filter((m) =>
					JSON.stringify(m.state.data ?? null).includes("ocicat_pat_"),
				);
			expect(held).toEqual([]);
		});
	});

	it("takes the focus to the copy button once it is shown", async () => {
		const { user } = await renderApp(PAGE);
		await user.click(
			await screen.findByRole("button", { name: "Crear token" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"CI",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear token" }),
		);
		await screen.findByText(SECRET_RE);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Copiar token" }),
			).toHaveFocus(),
		);
	});
});

describe("the token list: revoke dialog", () => {
	it("forgets an old error when it opens again", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: { tokens: [seedToken()] },
		});
		db.failures["DELETE /tokens/k1"] = {
			status: 500,
			code: "internal",
			message: "Something failed on the server",
		};
		await user.click(
			await screen.findByRole("button", { name: "Revocar Laptop" }),
		);
		let dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Revocar" }));
		expect(
			await within(dialog).findByText("Something failed on the server"),
		).toBeInTheDocument();
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await user.click(screen.getByRole("button", { name: "Revocar Laptop" }));
		dialog = await screen.findByRole("dialog");
		expect(
			within(dialog).queryByText("Something failed on the server"),
		).toBeNull();
	});

	it("reloads the list when the revoke fails because the token is already gone", async () => {
		const { user, db } = await renderApp(PAGE, {
			db: { tokens: [seedToken()] },
		});
		await screen.findByText("Laptop");
		db.failures["DELETE /tokens/k1"] = {
			status: 404,
			code: "not_found",
			message: "No encontramos ese token",
		};
		// Meanwhile it was revoked elsewhere.
		const row = db.tokens[0];
		if (row) row.revokedAt = Date.now();
		await user.click(screen.getByRole("button", { name: "Revocar Laptop" }));
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Revocar",
			}),
		);
		await waitFor(() => expect(screen.queryByText("Laptop")).toBeNull());
	});
});

describe("snippets carry the secret, or a placeholder", () => {
	const SECRET = "ocicat_pat_AbCd1234_0123456789abcdefghijklmnopqrstuv";
	const url = URL_MCP;

	it("injects the secret into every snippet", () => {
		expect(claudeCodeCommand(url, SECRET)).toContain(`Bearer ${SECRET}`);
		expect(cursorJson(url, SECRET)).toContain(`Bearer ${SECRET}`);
		expect(vscodeJson(url, SECRET)).toContain(`Bearer ${SECRET}`);
		expect(windsurfJson(url, SECRET)).toContain(`Bearer ${SECRET}`);
		const cursor = cursorLink(url, SECRET);
		expect(
			atob(decodeURIComponent(cursor.split("config=")[1] ?? "")),
		).toContain(`Bearer ${SECRET}`);
		const vscode = vscodeLink(url, SECRET);
		expect(decodeURIComponent(vscode)).toContain(`Bearer ${SECRET}`);
		expect(bridgeCommand(url, SECRET)).toBe(
			`PULSO_TOKEN=${SECRET} npx @cactusdeck/pulso-mcp --url ${url}`,
		);
	});

	it("uses a placeholder in the bridge when there is no fresh token, like the header", async () => {
		const { user } = await renderApp(PAGE);
		await user.click(await screen.findByRole("tab", { name: "Otro cliente" }));
		expect(
			await screen.findByText("Authorization: Bearer <TU_TOKEN>"),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				`PULSO_TOKEN=<TU_TOKEN> npx @cactusdeck/pulso-mcp --url ${URL_MCP}`,
			),
		).toBeInTheDocument();
	});

	it("shows the real secret in every tab after creating a token", async () => {
		const { user } = await renderApp(PAGE);
		await user.click(
			await screen.findByRole("button", { name: "Crear token" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"CI",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear token" }),
		);
		const secret = (await screen.findByText(SECRET_RE)).textContent ?? "";
		for (const tab of ["Cursor", "VS Code", "Windsurf"]) {
			await user.click(await screen.findByRole("tab", { name: tab }));
			expect(
				await screen.findByText(new RegExp(`Bearer ${secret}`)),
			).toBeInTheDocument();
		}
		await user.click(await screen.findByRole("tab", { name: "Otro cliente" }));
		expect(
			await screen.findByText(`Authorization: Bearer ${secret}`),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				`PULSO_TOKEN=${secret} npx @cactusdeck/pulso-mcp --url ${URL_MCP}`,
			),
		).toBeInTheDocument();
	});
});
