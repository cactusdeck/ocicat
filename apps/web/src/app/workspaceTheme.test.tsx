import { resolveTheme, themeToCss } from "@ocicat/shared";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { makeTheme } from "../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../testing/render";
import { installRealtime } from "../testing/server";
import { applyWorkspaceTheme, setThemeLinkVersion } from "./workspaceTheme";

const STYLE = "#ocicat-workspace-theme";
const violet = "#7c3aed";
const accentOf = (hex: string, mode: "light" | "dark" = "light") =>
	resolveTheme(hex).colors[mode].accent;
const painted = () => document.head.querySelector<HTMLStyleElement>(STYLE);

afterEach(() => {
	applyWorkspaceTheme(null);
	for (const el of document.head.querySelectorAll("link[data-test]"))
		el.remove();
});

describe("applyWorkspaceTheme", () => {
	it("writes one style at the end of the head with the theme's own colors", () => {
		const theme = makeTheme({ accent: violet, workspaceId: "w1" });
		applyWorkspaceTheme(theme);
		const el = painted();
		expect(el?.textContent).toBe(themeToCss(theme.colors));
		expect(el?.textContent).toContain(`--accent:${accentOf(violet)}`);
		expect(document.head.lastElementChild).toBe(el);
	});

	it("replaces it instead of adding another, and stays after later styles", () => {
		applyWorkspaceTheme(makeTheme({ accent: violet }));
		const later = document.createElement("style");
		later.dataset.test = "later";
		document.head.append(later);
		applyWorkspaceTheme(makeTheme({ accent: "#b4232f" }));
		expect(document.head.querySelectorAll(STYLE)).toHaveLength(1);
		expect(painted()?.textContent).toContain(`--accent:${accentOf("#b4232f")}`);
		expect(document.head.lastElementChild).toBe(painted());
		later.remove();
	});

	it("paints a space's neutrals too: warm with its accent, plain grays with the tint off", () => {
		applyWorkspaceTheme(makeTheme({ accent: "#d9480f", workspaceId: "w1" }));
		const warm = resolveTheme("#d9480f").colors;
		expect(painted()?.textContent).toContain(
			`--surface:${warm.light.surface};`,
		);
		applyWorkspaceTheme(
			makeTheme({
				accent: "#d9480f",
				workspaceId: "w1",
				tintBackgrounds: false,
			}),
		);
		const gray = resolveTheme("#d9480f", { tint: false }).colors;
		expect(painted()?.textContent).toBe(themeToCss(gray));
		expect(gray.light.surface).not.toBe(warm.light.surface);
	});

	it("takes it away with null", () => {
		applyWorkspaceTheme(makeTheme({ accent: violet }));
		applyWorkspaceTheme(null);
		expect(painted()).toBeNull();
		applyWorkspaceTheme(null);
		expect(painted()).toBeNull();
	});
});

describe("setThemeLinkVersion", () => {
	it("points /theme.css at ?v=<version> and keeps one link", () => {
		const link = document.createElement("link");
		link.rel = "stylesheet";
		link.href = "/theme.css";
		link.dataset.test = "1";
		document.head.append(link);
		setThemeLinkVersion(3);
		expect(link.getAttribute("href")).toBe("/theme.css?v=3");
		setThemeLinkVersion(3);
		expect(link.getAttribute("href")).toBe("/theme.css?v=3");
		setThemeLinkVersion(4);
		expect(link.getAttribute("href")).toBe("/theme.css?v=4");
	});

	it("does nothing when the page has no such link", () => {
		expect(() => setThemeLinkVersion(9)).not.toThrow();
	});
});

describe("entering and leaving a space", () => {
	it("paints the space's accent while it is open and removes it on leaving", async () => {
		const { view } = await renderApp("/w/acme", {
			db: {
				workspaceThemes: {
					w1: makeTheme({ accent: violet, workspaceId: "w1", version: 2 }),
				},
			},
		});
		await waitFor(() =>
			expect(painted()?.textContent).toContain(`--accent:${accentOf(violet)}`),
		);
		expect(painted()?.textContent).toContain(
			`--accent:${accentOf(violet, "dark")}`,
		);
		view.unmount();
		expect(painted()).toBeNull();
	});

	it("leaves the page without a style of its own when there is no theme to paint", async () => {
		const { view } = await renderApp("/login", { db: { session: null } });
		await screen.findByRole("heading", { level: 1 });
		expect(painted()).toBeNull();
		view.unmount();
	});
});

describe("a theme event", () => {
	it("repaints every open tab without reloading", async () => {
		const rt = installRealtime();
		const link = document.createElement("link");
		link.rel = "stylesheet";
		link.href = "/theme.css";
		link.dataset.test = "1";
		document.head.append(link);
		const { db } = await renderApp("/w/acme", {
			db: {
				workspaceThemes: {
					w1: makeTheme({ accent: violet, workspaceId: "w1", version: 2 }),
				},
			},
		});
		await waitFor(() =>
			expect(painted()?.textContent).toContain(`--accent:${accentOf(violet)}`),
		);
		// An admin changes the space's accent elsewhere; the event only says "something changed".
		db.theme = makeTheme({ version: 3 });
		db.workspaceThemes.w1 = makeTheme({
			accent: "#b4232f",
			workspaceId: "w1",
			version: 3,
		});
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event({ type: "theme", workspaceId: "w1", version: 3, at: 1 });
		});
		await waitFor(() =>
			expect(painted()?.textContent).toContain(
				`--accent:${accentOf("#b4232f")}`,
			),
		);
		expect(painted()?.textContent).not.toContain(accentOf(violet));
		expect(link.getAttribute("href")).toBe("/theme.css?v=3");
		await expectNoA11yViolations();
	});
});
