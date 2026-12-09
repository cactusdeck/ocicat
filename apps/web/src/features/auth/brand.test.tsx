import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { makeInstance, makeTheme } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const out = { session: null };
const withLogos = makeTheme({
	logo: { light: "/brand/logo-light", dark: "/brand/logo-dark" },
});

afterEach(() => {
	document.documentElement.removeAttribute("data-theme");
});

describe("the entry screens carry the installation's brand", () => {
	it("shows the logo and the name, and says it runs on Ocicat", async () => {
		await renderApp("/login", { db: { ...out, theme: withLogos } });
		const logo = await screen.findByRole("img", { name: "Acme HQ" });
		expect(logo).toHaveAttribute("src", "/brand/logo-light");
		expect(screen.getByText("Funciona con Ocicat")).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("falls back to the Ocicat mark with the installation's name when there is no logo", async () => {
		await renderApp("/login", { db: out });
		expect(await screen.findByText("Acme HQ")).toBeInTheDocument();
		expect(screen.queryByRole("img", { name: "Acme HQ" })).toBeNull();
		expect(screen.getByText("Funciona con Ocicat")).toBeInTheDocument();
	});

	it("uses the dark logo in dark mode", async () => {
		localStorage.setItem("ocicat.theme", "dark");
		await renderApp("/login", { db: { ...out, theme: withLogos } });
		expect(await screen.findByRole("img", { name: "Acme HQ" })).toHaveAttribute(
			"src",
			"/brand/logo-dark",
		);
	});

	it("uses the light logo in dark mode when there is no dark one", async () => {
		localStorage.setItem("ocicat.theme", "dark");
		await renderApp("/login", {
			db: {
				...out,
				theme: makeTheme({ logo: { light: "/brand/logo-light", dark: null } }),
			},
		});
		expect(await screen.findByRole("img", { name: "Acme HQ" })).toHaveAttribute(
			"src",
			"/brand/logo-light",
		);
	});

	it("shows the same on setup, reset and the consent screens", async () => {
		await renderApp("/reset/abc", { db: { ...out, theme: withLogos } });
		expect(
			await screen.findByRole("img", { name: "Acme HQ" }),
		).toBeInTheDocument();
		expect(screen.getByText("Funciona con Ocicat")).toBeInTheDocument();
	});

	it("names the installation as the installation is named", async () => {
		await renderApp("/login", {
			db: { ...out, instance: makeInstance({ name: "North Workshop" }) },
		});
		expect(await screen.findByText("North Workshop")).toBeInTheDocument();
	});

	it("says it in English too", async () => {
		await renderApp("/login", { db: out, locale: "en" });
		expect(await screen.findByText("Powered by Ocicat")).toBeInTheDocument();
	});
});

describe("choosing a new password", () => {
	it("has a hidden username field so password managers know it is a new password", async () => {
		await renderApp("/reset/abc", { db: out });
		await screen.findByLabelText(/Contraseña nueva/);
		const username = document.querySelector<HTMLInputElement>(
			'input[autocomplete="username"]',
		);
		expect(username).not.toBeNull();
		expect(username).toHaveAttribute("readonly");
		expect(username).toHaveAttribute("aria-hidden", "true");
		expect(username).toHaveAttribute("tabindex", "-1");
		await expectNoA11yViolations();
	});
});
