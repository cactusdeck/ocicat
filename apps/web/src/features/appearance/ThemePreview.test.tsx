import { DEFAULT_PRIORITY_APPEARANCE } from "@ocicat/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { activateLocale } from "../../i18n";
import { makeTheme } from "../../testing/fixtures";

// The engine corrects dark only together with light today, so the dark-only notice is reached
// with an engine that says so.
vi.mock("@ocicat/shared", async (original) => {
	const shared = await original<typeof import("@ocicat/shared")>();
	return {
		...shared,
		resolveTheme: (accent: string, options?: { tint?: boolean }) => {
			const { colors } = shared.resolveTheme(accent, options);
			const dark = { ...colors.dark, accent: "#3dd68c" };
			return {
				colors: { ...colors, dark },
				adjusted: { light: false, dark: true },
			};
		},
	};
});

import { ThemePreview } from "./ThemePreview";

describe("ThemePreview", () => {
	it("tells when only the dark mode was adjusted, with the corrected color", async () => {
		await activateLocale("es");
		render(
			<ThemePreview
				accent={makeTheme().accent}
				name="Acme"
				logo={{ light: null, dark: null }}
				priorities={DEFAULT_PRIORITY_APPEARANCE}
			/>,
		);
		expect(
			screen.getByText(
				"Ajustamos tu color en el modo oscuro para que se lea bien",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText("Corregido: #3dd68c (Modo oscuro)"),
		).toBeInTheDocument();
		expect(screen.queryByText(/Modo claro\)/)).toBeNull();
	});
});
