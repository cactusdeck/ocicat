import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeAll, describe, expect, it } from "vitest";
import { activateLocale } from "../i18n";
import { Providers } from "./providers";
import { AppRoutes } from "./router";

beforeAll(() => activateLocale("es"));

describe("AppRoutes", () => {
	it("renders the placeholder home at /", async () => {
		render(
			<Providers>
				<MemoryRouter initialEntries={["/"]}>
					<AppRoutes />
				</MemoryRouter>
			</Providers>,
		);
		expect(
			await screen.findByRole("heading", { name: "Pulso" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("status", { name: "Cargando" }),
		).toBeInTheDocument();
	});

	it("exposes the UI gallery in development", async () => {
		render(
			<Providers>
				<MemoryRouter initialEntries={["/dev/ui"]}>
					<AppRoutes />
				</MemoryRouter>
			</Providers>,
		);
		expect(
			await screen.findByRole("heading", { name: "UI primitives" }),
		).toBeInTheDocument();
	});
});
