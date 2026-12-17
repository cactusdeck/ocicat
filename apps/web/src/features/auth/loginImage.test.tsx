import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { FakeConsent } from "../../testing/agentHandlers";
import { makeTheme } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const out = { session: null };
const consent: FakeConsent = {
	state: "open",
	redirectUri: "https://claude.ai/api/mcp/callback",
	clientState: "xyz",
	request: {
		client: { name: "Claude" },
		redirectHost: "claude.ai",
		maxScope: "read",
		workspaces: [],
		expiresAt: Date.now() + 600_000,
	},
};
const withImage = { ...out, theme: makeTheme({ loginImage: "/brand/b1" }) };

/** The page every entry screen shares: the element around `main`. */
const page = () => {
	const main = document.querySelector("main");
	if (!main?.parentElement) throw new Error("no entry page");
	return main.parentElement;
};
const panel = () =>
	document.querySelector<HTMLElement>("[data-login-image]") ?? null;

// jsdom applies no style sheet and loads no image: here the DOM and the CSS variable; that the
// image appears only from 900 px (and is never downloaded below) is the style sheet's job
// (authLayoutStyles.test.ts) and the e2e's, which watches the network.
describe("the installation's image on the entry screens", () => {
	it("with an image (a 1,200 px screen), the page has a decorative panel that carries it as a CSS variable", async () => {
		await renderApp("/login", { db: withImage });
		await screen.findByRole("heading", { name: "Inicia sesión" });
		await waitFor(() => expect(panel()).not.toBeNull());
		const el = panel() as HTMLElement;
		expect(el.style.getPropertyValue("--login-image")).toBe('url("/brand/b1")');
		expect(el).toHaveAttribute("aria-hidden", "true");
		expect(el).toBeEmptyDOMElement();
		// A background, never an <img>: nothing that a narrow screen would download.
		expect(document.querySelector('img[src="/brand/b1"]')).toBeNull();
		expect(el.parentElement).toBe(page());
		expect([...page().children].map((c) => c.tagName.toLowerCase())).toEqual([
			"div",
			"main",
			"footer",
		]);
		await expectNoA11yViolations();
	});

	it("without an image (an 800 px screen too), the page is what it was: main and footer, no panel", async () => {
		await renderApp("/login", { db: out });
		await screen.findByRole("heading", { name: "Inicia sesión" });
		expect(panel()).toBeNull();
		const root = page();
		expect([...root.children].map((c) => c.tagName.toLowerCase())).toEqual([
			"main",
			"footer",
		]);
		expect(root.classList).toHaveLength(1);
		expect(root.getAttribute("style")).toBeNull();
		expect(document.body.innerHTML).not.toContain("--login-image");
	});

	it("shows on the other entry screens too, the OAuth consent (signed in) included", async () => {
		const theme = withImage.theme;
		for (const [path, db] of [
			["/reset", withImage],
			["/reset/abc", withImage],
			["/invite/abc", withImage],
			["/unsubscribe/abc", withImage],
			[
				"/oauth/consent?request_id=sealed-1",
				{ theme, consents: { "sealed-1": consent } },
			],
		] as const) {
			const { view } = await renderApp(path, { db });
			await waitFor(() => expect(panel(), path).not.toBeNull(), {
				timeout: 3000,
			});
			view.unmount();
		}
		// Five screens; in this environment each first load passes 300 ms, so each one shows the
		// loading mark and keeps it until it has formed (~1.2 s per screen).
	}, 20_000);

	it("ignores a value that is not a /brand/ path, so nothing odd reaches the style", async () => {
		for (const loginImage of [
			'/brand/x") ; background: url("https://evil.example/a.png',
			"https://evil.example/a.png",
			"/api/v1/auth/me",
		]) {
			const { view } = await renderApp("/login", {
				db: { ...out, theme: makeTheme({ loginImage }) },
			});
			await screen.findByRole("heading", { name: "Inicia sesión" });
			expect(panel()).toBeNull();
			view.unmount();
		}
	});
});
