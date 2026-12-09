import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { http } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { Providers } from "../app/providers";
import { activateLocale } from "../i18n";
import { makeTheme } from "../testing/fixtures";
import { installFakeApi, server } from "../testing/server";
import { BrandMark } from "./BrandMark";

afterEach(() => {
	for (const m of document.head.querySelectorAll('meta[name="ocicat-name"]'))
		m.remove();
});

describe("BrandMark", () => {
	it("starts with the name the server wrote into index.html, not with 'Ocicat', while ocicat.json is on its way", async () => {
		await activateLocale("es");
		const meta = document.createElement("meta");
		meta.name = "ocicat-name";
		meta.content = "North Workshop";
		document.head.append(meta);
		server.use(
			http.get("*/.well-known/ocicat.json", () => new Promise(() => {})),
		);
		render(
			<Providers>
				<BrandMark />
			</Providers>,
		);
		expect(screen.getByText("North Workshop")).toBeInTheDocument();
		expect(screen.queryByText("Ocicat")).toBeNull();
	});

	it("falls back to 'Ocicat' when the page carries no name", async () => {
		await activateLocale("es");
		server.use(
			http.get("*/.well-known/ocicat.json", () => new Promise(() => {})),
		);
		render(
			<Providers>
				<BrandMark />
			</Providers>,
		);
		expect(screen.getByText("Ocicat")).toBeInTheDocument();
	});

	it("the tile's cat polygons are the favicon's", async () => {
		await activateLocale("es");
		const favicon = readFileSync(
			resolve(import.meta.dirname, "../../public/favicon.svg"),
			"utf8",
		);
		const faviconCat = [...favicon.matchAll(/<polygon points="([^"]+)"/g)].map(
			(m) => m[1],
		);
		expect(faviconCat.length).toBeGreaterThan(0);
		server.use(
			http.get("*/.well-known/ocicat.json", () => new Promise(() => {})),
		);
		const { container } = render(
			<Providers>
				<BrandMark />
			</Providers>,
		);
		const tile = container.querySelector("svg rect");
		expect(tile).toHaveAttribute("rx", "7");
		expect(tile).toHaveAttribute("fill", "currentColor");
		const cat = [...container.querySelectorAll("svg polygon")];
		expect(cat.map((p) => p.getAttribute("points"))).toEqual(faviconCat);
		for (const p of cat)
			expect(p).toHaveAttribute("fill", "var(--accent-contrast)");
	});

	it("with a logo it shows the logo, not the tile", async () => {
		await activateLocale("es");
		installFakeApi({
			theme: makeTheme({ logo: { light: "/brand/logo-light", dark: null } }),
		});
		const { container } = render(
			<Providers>
				<BrandMark />
			</Providers>,
		);
		expect(await screen.findByRole("img", { name: "Acme HQ" })).toHaveAttribute(
			"src",
			"/brand/logo-light",
		);
		expect(container.querySelector("svg")).toBeNull();
	});
});
