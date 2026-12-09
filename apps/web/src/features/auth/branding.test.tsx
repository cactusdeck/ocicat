import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setAppName } from "../../i18n";
import { makeInstance, makeUser } from "../../testing/fixtures";
import { makeFakeMail } from "../../testing/mailHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

// The brand an extension gives the installation, as `/instance` says it.

const out = { session: null };
const WHITE = { showPoweredBy: false, appName: "Acme", mcpName: "acme" };
const admin = makeUser({ isInstanceAdmin: true });

afterEach(() => {
	setAppName("Ocicat");
});

describe("powered by", () => {
	it.each([
		["/login", true],
		["/reset", true],
		["/setup", false],
	] as const)(
		"is not on %s when the brand hides it",
		async (route, setupDone) => {
			await renderApp(route, {
				db: { ...out, instance: makeInstance({ setupDone, branding: WHITE }) },
			});
			await screen.findByRole("heading", { level: 1 });
			expect(screen.queryByText("Funciona con Ocicat")).toBeNull();
			await expectNoA11yViolations();
		},
	);

	it("stays while the brand does not hide it, whatever the app is called", async () => {
		await renderApp("/login", {
			db: {
				...out,
				instance: makeInstance({
					branding: { showPoweredBy: true, appName: "Acme", mcpName: "ocicat" },
				}),
			},
			locale: "en",
		});
		expect(await screen.findByText("Powered by Ocicat")).toBeInTheDocument();
	});
});

describe("the app's name", () => {
	it("is Ocicat without an extension, whatever the installation is called", async () => {
		await renderApp("/setup", {
			db: {
				...out,
				instance: makeInstance({ name: "Acme", setupDone: false }),
			},
		});
		expect(
			await screen.findByRole("heading", {
				name: "Te damos la bienvenida a Ocicat",
			}),
		).toBeInTheDocument();
		expect(screen.getByText("Funciona con Ocicat")).toBeInTheDocument();
	});

	it.each([
		["/setup", false, "Te damos la bienvenida a Acme"],
		["/reset", true, "Este Acme no puede enviar correos"],
		["/admin/mail", true, "Este Acme todavía no envía correos"],
		["/settings/profile", true, "Tu bandeja de Acme"],
		[
			"/w/acme/settings/integrations/import",
			true,
			"Cada proyecto del archivo se convierte en un proyecto nuevo de Acme",
		],
	] as const)(
		"renders as the brand's on %s",
		async (route, setupDone, text) => {
			const session = route === "/setup" || route === "/reset" ? out : {};
			await renderApp(route, {
				db: {
					...session,
					users: [admin],
					mail: makeFakeMail(),
					instance: makeInstance({ setupDone, branding: WHITE }),
				},
			});
			await screen.findAllByText(text, { exact: false });
			expect(document.body.textContent).toContain(text);
		},
	);

	it("follows /instance when it is read again", async () => {
		const realtime = installRealtime();
		const { db } = await renderApp("/settings/profile");
		await screen.findByText("Tu bandeja de Ocicat", { exact: false });
		db.instance = makeInstance({ branding: WHITE });
		while (realtime.open === 0) await new Promise((r) => setTimeout(r, 10));
		act(() =>
			realtime.event({ type: "theme", workspaceId: "w1", version: 2, at: 1 }),
		);
		await screen.findByText("Tu bandeja de Acme", { exact: false });
	});
});

describe("with the app renamed", () => {
	it("the tab's title ends with the app's name", async () => {
		await renderApp("/login", {
			db: { ...out, instance: makeInstance({ branding: WHITE }) },
		});
		await screen.findByRole("heading", { level: 1 });
		await waitFor(() => expect(document.title.endsWith(" · Acme")).toBe(true));
		expect(document.title).not.toContain("Ocicat");
	});

	it("the agent's connection snippets name the MCP server as the brand does", async () => {
		const { user } = await renderApp("/w/acme/settings/agents", {
			db: { instance: makeInstance({ branding: WHITE }) },
		});
		await user.click(await screen.findByRole("tab", { name: "Claude Code" }));
		expect(
			await screen.findByText(/^claude mcp add --transport http acme /),
		).toBeInTheDocument();
	});
});
