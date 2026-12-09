import { render, screen } from "@testing-library/react";
import { http } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { Providers } from "../app/providers";
import { activateLocale } from "../i18n";
import { server } from "../testing/server";
import { BrandMark } from "./BrandMark";

afterEach(() => {
	for (const m of document.head.querySelectorAll('meta[name="ocicat-name"]'))
		m.remove();
});

describe("BrandMark", () => {
	it("starts with the name the server wrote into index.html, not with 'Pulso', while ocicat.json is on its way", async () => {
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
		expect(screen.queryByText("Pulso")).toBeNull();
	});

	it("falls back to 'Pulso' when the page carries no name", async () => {
		await activateLocale("es");
		server.use(
			http.get("*/.well-known/ocicat.json", () => new Promise(() => {})),
		);
		render(
			<Providers>
				<BrandMark />
			</Providers>,
		);
		expect(screen.getByText("Pulso")).toBeInTheDocument();
	});
});
