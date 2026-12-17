import { PALETTE, resolveAccent, resolveTheme } from "@ocicat/shared";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
	makeMember,
	makeTheme,
	makeUser,
	makeWorkspace,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser({ isInstanceAdmin: true });
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const adminDb = () => ({
	users: [ana, beto],
	members: {
		w1: [makeMember(ana, "admin"), makeMember(beto, "member")],
	},
});

/** A PNG's signature and IHDR (64 × 64): the server reads the size from it and caps it. */
const PNG = [
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
	0x52, 0, 0, 0, 64, 0, 0, 0, 64, 8, 6, 0, 0, 0, 0, 0, 0, 0,
];
const PNG_SIGNATURE = PNG.slice(0, 8);
const file = (name: string, type: string, bytes: number[], size = 64) => {
	const data = new Uint8Array(size);
	data.set(bytes);
	return new File([data], name, { type });
};

const pane = (mode: "light" | "dark") => {
	const el = document.querySelector<HTMLElement>(`[data-preview="${mode}"]`);
	if (!el) throw new Error(`no ${mode} preview`);
	return el;
};
const paneAccent = (mode: "light" | "dark") =>
	pane(mode).style.getPropertyValue("--accent");

const accentBox = () => screen.findByLabelText("Color de acento");
const tintBox = () =>
	screen.getByRole("checkbox", {
		name: "Teñir los fondos con el color de acento",
	});
const paneVar = (mode: "light" | "dark", name: string) =>
	pane(mode).style.getPropertyValue(name);
const writes = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method !== "GET");

async function open(db = adminDb()) {
	const view = await renderApp("/admin/appearance", { db });
	await accentBox();
	return view;
}

describe("who sees the appearance settings", () => {
	it("a member is told the page does not exist, and a space member does not get the tab", async () => {
		await renderApp("/admin/appearance", {
			db: { ...adminDb(), session: "u2" },
		});
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
		expect(screen.queryByLabelText("Color de acento")).toBeNull();
	});

	it("a member of a space is sent to Members and sees no Appearance tab", async () => {
		const { path } = await renderApp("/w/acme/settings/appearance", {
			db: { ...adminDb(), session: "u2" },
		});
		await waitFor(() => expect(path()).toBe("/w/acme/settings/members"));
		expect(screen.queryByRole("link", { name: "Apariencia" })).toBeNull();
	});

	it("an admin of the space has the tab, and so does the administration", async () => {
		await renderApp("/w/acme/settings/appearance", { db: adminDb() });
		expect(
			await screen.findByRole("link", { name: "Apariencia" }),
		).toBeInTheDocument();
	});

	it("the administration lists Appearance among its sections", async () => {
		const { user, path } = await renderApp("/admin/people", { db: adminDb() });
		await user.click(await screen.findByRole("link", { name: "Apariencia" }));
		expect(path()).toBe("/admin/appearance");
		expect(await accentBox()).toHaveValue("#1a7f55");
	});
});

describe("the live preview", () => {
	it("shows light and dark side by side and follows the accent without saving", async () => {
		const { user, db } = await open();
		expect(paneAccent("light")).toBe("#1a7f55");
		const box = await accentBox();
		await user.clear(box);
		await user.type(box, "#2f6bd8");
		const expected = resolveAccent("#2f6bd8", "light").tokens.accent;
		expect(paneAccent("light")).toBe(expected);
		expect(paneAccent("dark")).toBe(
			resolveAccent("#2f6bd8", "dark").tokens.accent,
		);
		expect(writes(db)).toEqual([]);
	});

	it("an invalid hex shows the field's error and the preview keeps the last valid color", async () => {
		const { user } = await open();
		const box = await accentBox();
		await user.clear(box);
		await user.type(box, "#2f6bd8");
		const kept = paneAccent("light");
		await user.type(box, "g");
		expect(
			await screen.findByText(/hexadecimal de 6 cifras/),
		).toBeInTheDocument();
		expect(box).toHaveAttribute("aria-invalid", "true");
		expect(paneAccent("light")).toBe(kept);
	});

	it.each(["#abc", "red", "#12345g"])("%s is not accepted", async (text) => {
		const { user, db } = await open();
		const box = await accentBox();
		await user.clear(box);
		await user.type(box, text);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		expect(
			await screen.findByText(/hexadecimal de 6 cifras/),
		).toBeInTheDocument();
		expect(writes(db)).toEqual([]);
	});

	it("tells when the color was adjusted, with the chosen and the corrected one", async () => {
		const { user } = await open();
		expect(screen.queryByText(/Ajustamos tu color/)).toBeNull();
		const box = await accentBox();
		await user.clear(box);
		await user.type(box, "#ffff00");
		const fixed = resolveAccent("#ffff00", "light").tokens.accent;
		expect(
			await screen.findByText(
				"Ajustamos tu color en el modo claro para que se lea bien",
			),
		).toBeInTheDocument();
		expect(screen.getByText("Tu color: #ffff00")).toBeInTheDocument();
		expect(
			screen.getByText(`Corregido: ${fixed} (Modo claro)`),
		).toBeInTheDocument();
		expect(fixed).not.toBe("#ffff00");
	});

	it("the palette suggestions set the color, and the picker too", async () => {
		const { user } = await open();
		const suggestions = screen.getByRole("radiogroup", {
			name: "Colores sugeridos",
		});
		expect(within(suggestions).getAllByRole("radio")).toHaveLength(12);
		await user.click(
			within(suggestions).getByRole("radio", { name: /^Azul / }),
		);
		expect((await accentBox()) as HTMLInputElement).not.toHaveValue("#1a7f55");
		fireEvent.change(screen.getByLabelText("Selector de color"), {
			target: { value: "#aa3344" },
		});
		expect(await accentBox()).toHaveValue("#aa3344");
	});

	it("paints the logo and the name of the draft", async () => {
		const { user } = await open();
		const name = screen.getByLabelText(/Nombre de la instalación/);
		await user.clear(name);
		await user.type(name, "My workshop");
		expect(within(pane("light")).getByText("My workshop")).toBeInTheDocument();
		expect(within(pane("dark")).getByText("My workshop")).toBeInTheDocument();
	});
});

describe("the background tint", () => {
	it("is on by default, explained, and the preview follows it without saving", async () => {
		const { user, db } = await open();
		const box = tintBox();
		expect(box).toBeChecked();
		expect(box).toHaveAccessibleDescription(
			/Los fondos, bordes y textos grises toman un matiz suave del acento/,
		);
		await user.clear(await accentBox());
		await user.type(await accentBox(), "#d9480f");
		const warm = resolveTheme("#d9480f").colors;
		expect(paneVar("light", "--surface")).toBe(warm.light.surface);
		expect(paneVar("dark", "--bg")).toBe(warm.dark.bg);
		await user.click(box);
		expect(box).not.toBeChecked();
		const gray = resolveTheme("#d9480f", { tint: false }).colors;
		expect(paneVar("light", "--surface")).toBe(gray.light.surface);
		expect(paneVar("dark", "--bg")).toBe(gray.dark.bg);
		expect(paneVar("light", "--surface")).not.toBe(warm.light.surface);
		expect(writes(db)).toEqual([]);
	});

	it("saving it sends only the tint, and the published theme follows", async () => {
		const { user, db } = await open();
		await user.click(tintBox());
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)?.body).toEqual({ tintBackgrounds: false }),
		);
		expect(await screen.findByText("Guardado")).toBeInTheDocument();
		expect(db.theme.tintBackgrounds).toBe(false);
		expect(db.theme.colors).toEqual(
			resolveTheme(db.theme.accent, { tint: false }).colors,
		);
		expect(tintBox()).not.toBeChecked();
		expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
	});

	it("a space shows the installation's choice while it inherits, and may choose its own", async () => {
		const { user, db } = await renderApp("/w/acme/settings/appearance", {
			db: {
				...adminDb(),
				workspaces: [makeWorkspace()],
				theme: makeTheme({ accent: "#d9480f", tintBackgrounds: false }),
			},
		});
		await accentBox();
		const box = tintBox();
		expect(box).not.toBeChecked();
		expect(box).toHaveAccessibleDescription(
			/Ahora usa lo que eligió la instalación/,
		);
		expect(paneVar("light", "--surface")).toBe(
			resolveTheme("#d9480f", { tint: false }).colors.light.surface,
		);
		await user.click(box);
		expect(box).toBeChecked();
		expect(box).not.toHaveAccessibleDescription(/Ahora usa/);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)?.body).toEqual({ tintBackgrounds: true }),
		);
		await waitFor(() =>
			expect(db.workspaceThemes.w1?.colors).toEqual(
				resolveTheme("#d9480f").colors,
			),
		);
	});
});

describe("saving", () => {
	it("sends only what changed, then shows it as saved", async () => {
		const { user, db } = await open();
		const box = await accentBox();
		await user.clear(box);
		await user.type(box, "#2f6bd8");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)).toMatchObject({
				method: "PATCH",
				path: "/admin/appearance",
				body: { accent: "#2f6bd8" },
			}),
		);
		expect(Object.keys(writes(db).at(-1)?.body as object)).toEqual(["accent"]);
		expect(await screen.findByText("Guardado")).toBeInTheDocument();
		expect(db.theme.accent).toBe("#2f6bd8");
		// Saved: nothing left to save or discard.
		expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
		expect(
			screen.getByRole("button", { name: "Descartar cambios" }),
		).toBeDisabled();
	});

	it("sends the name, the first day of the week and a priority when those change", async () => {
		const { user, db } = await open();
		const name = screen.getByLabelText(/Nombre de la instalación/);
		await user.clear(name);
		await user.type(name, "Workshop");
		await user.click(
			screen.getByRole("combobox", { name: "Primer día de la semana" }),
		);
		await user.click(await screen.findByRole("option", { name: "Domingo" }));
		await user.click(screen.getByRole("combobox", { name: "Icono de Alta" }));
		await user.click(await screen.findByRole("option", { name: "Llama" }));
		await user.click(
			screen.getByRole("combobox", { name: "Color de Urgente" }),
		);
		await user.click(await screen.findByRole("option", { name: "Rojo" }));
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(writes(db)).toHaveLength(1));
		const body = writes(db)[0]?.body as Record<string, unknown>;
		expect(Object.keys(body).sort()).toEqual([
			"name",
			"priorities",
			"weekStartsOn",
		]);
		expect(body).toMatchObject({
			name: "Workshop",
			weekStartsOn: 0,
			priorities: {
				urgent: { color: "red", icon: "alert" },
				high: { color: null, icon: "flame" },
				medium: { color: null, icon: "bars-2" },
			},
		});
		expect(db.theme.weekStartsOn).toBe(0);
		expect(db.instance.name).toBe("Workshop");
	});

	it("shows the server's error and keeps the draft", async () => {
		const { user, db } = await open();
		db.failures["PATCH /admin/appearance"] = {
			status: 500,
			code: "internal",
			message: "Something failed while saving",
		};
		const box = await accentBox();
		await user.clear(box);
		await user.type(box, "#2f6bd8");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Something failed while saving",
		);
		expect(box).toHaveValue("#2f6bd8");
		expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled();
	});

	it("Discard goes back to what is saved", async () => {
		const { user, db } = await open();
		const box = await accentBox();
		await user.clear(box);
		await user.type(box, "#2f6bd8");
		await user.click(screen.getByRole("button", { name: "Descartar cambios" }));
		expect(await accentBox()).toHaveValue("#1a7f55");
		expect(paneAccent("light")).toBe("#1a7f55");
		expect(writes(db)).toEqual([]);
	});

	it("a full disk gets its own message", async () => {
		const { db } = await open();
		db.failures["POST /admin/appearance/assets"] = {
			status: 507,
			code: "storage_full",
			message: "Insufficient Storage",
		};
		fireEvent.change(screen.getByLabelText(/Logo para el modo claro/), {
			target: { files: [file("logo.png", "image/png", PNG)] },
		});
		expect(
			await screen.findByText(/No hay espacio en el servidor/),
		).toBeInTheDocument();
		expect(writes(db)).toEqual([]);
	});
});

describe("logos", () => {
	it("uploads a PNG, previews it and saves its id", async () => {
		const { user, db } = await open();
		fireEvent.change(screen.getByLabelText(/Logo para el modo claro/), {
			target: { files: [file("logo.png", "image/png", PNG)] },
		});
		await waitFor(() =>
			expect(pane("light").querySelector("img")?.getAttribute("src")).toMatch(
				/^\/brand\/brand\d+$/,
			),
		);
		// The dark mode uses the light logo while it has none of its own.
		expect(pane("dark").querySelector("img")?.getAttribute("src")).toBe(
			pane("light").querySelector("img")?.getAttribute("src"),
		);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)).toMatchObject({
				path: "/admin/appearance",
				body: { logoLightId: expect.stringMatching(/^brand/) },
			}),
		);
	});

	it("refuses a 600 KB file and a GIF before any request", async () => {
		const { db } = await open();
		const input = screen.getByLabelText(/Logo para el modo claro/);
		fireEvent.change(input, {
			target: {
				files: [file("large.png", "image/png", PNG, 600 * 1024)],
			},
		});
		expect(
			await screen.findByText("El archivo pesa más de 512 KB"),
		).toBeInTheDocument();
		const gif = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
		fireEvent.change(input, {
			target: { files: [file("animado.gif", "image/gif", gif)] },
		});
		expect(
			await screen.findByText("Usa una imagen PNG, JPEG o WebP"),
		).toBeInTheDocument();
		expect(writes(db)).toEqual([]);
	});

	it("a PNG whose header does not say its size gets the server's message", async () => {
		const { db } = await open();
		fireEvent.change(screen.getByLabelText(/Logo para el modo claro/), {
			target: { files: [file("logo.png", "image/png", PNG_SIGNATURE)] },
		});
		expect(
			await screen.findByText("No pudimos leer el tamaño de la imagen"),
		).toBeInTheDocument();
		expect(writes(db).map((c) => c.path)).toEqual(["/admin/appearance/assets"]);
	});

	it("goes by the bytes, not by the name: a .png that is HTML is refused", async () => {
		const { db } = await open();
		const html = Array.from("<html>", (c) => c.charCodeAt(0));
		fireEvent.change(screen.getByLabelText(/Logo para el modo claro/), {
			target: { files: [file("fake.png", "image/png", html)] },
		});
		expect(
			await screen.findByText("Usa una imagen PNG, JPEG o WebP"),
		).toBeInTheDocument();
		expect(writes(db)).toEqual([]);
	});

	it("Remove clears the logo and saves null", async () => {
		const { user, db } = await open(adminDbWithLogo());
		await user.click(
			await screen.findByRole("button", {
				name: "Quitar: Logo para el modo claro",
			}),
		);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)?.body).toEqual({ logoLightId: null }),
		);
	});
});

function adminDbWithLogo() {
	return {
		...adminDb(),
		theme: makeTheme({ logo: { light: "/brand/old", dark: null } }),
	};
}

describe("a space's appearance", () => {
	const spaceDb = () => ({
		...adminDb(),
		workspaces: [makeWorkspace()],
		theme: makeTheme({ accent: "#2f6bd8" }),
		workspaceAppearance: {
			w1: {
				accent: "#aa3344",
				logoLightId: "own",
				logoDarkId: null,
				loadingAnimationId: null,
				tintBackgrounds: false,
			},
		},
		brandAssets: { own: { workspaceId: "w1" } },
		workspaceThemes: {
			w1: makeTheme({
				workspaceId: "w1",
				accent: "#aa3344",
				tintBackgrounds: false,
				logo: { light: "/brand/own", dark: null },
			}),
		},
	});

	it("only offers logos and accent, and 'Use the installation's' sends null for each", async () => {
		const { user, db } = await renderApp("/w/acme/settings/appearance", {
			db: spaceDb(),
		});
		expect(await accentBox()).toHaveValue("#aa3344");
		expect(screen.queryByLabelText(/Nombre de la instalación/)).toBeNull();
		expect(screen.queryByLabelText(/favicon/)).toBeNull();
		expect(screen.queryByText("Prioridades")).toBeNull();
		await user.click(
			screen.getByRole("button", { name: "Usar los de la instalación" }),
		);
		// The preview now shows the installation's accent.
		expect(paneAccent("light")).toBe(
			resolveAccent("#2f6bd8", "light").tokens.accent,
		);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)).toMatchObject({
				method: "PATCH",
				path: "/workspaces/w1/appearance",
				body: { accent: null, logoLightId: null, tintBackgrounds: null },
			}),
		);
		expect(writes(db).at(-1)?.body).toEqual({
			accent: null,
			logoLightId: null,
			tintBackgrounds: null,
		});
		expect(db.workspaceThemes.w1).toBeUndefined();
	});

	it("a space with only a light logo shows it in dark mode too, never the installation's dark one", async () => {
		const both = {
			...spaceDb(),
			theme: makeTheme({
				accent: "#2f6bd8",
				logo: { light: "/brand/inst-light", dark: "/brand/inst-dark" },
			}),
		};
		const { user, db } = await renderApp("/w/acme/settings/appearance", {
			db: both,
		});
		const box = await accentBox();
		expect(pane("dark").querySelector("img")?.getAttribute("src")).toBe(
			"/brand/own",
		);
		// The empty dark field says so, rather than claiming the installation's logo.
		expect(screen.getByText("Sin imagen")).toBeInTheDocument();
		// Only the loading animation (which this space does not set) says it inherits.
		expect(screen.getAllByText("Usa la de la instalación")).toHaveLength(1);
		// The server publishes the pair the same way.
		box.focus();
		await user.keyboard("{Control>}a{/Control}#aa3355");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(db.workspaceThemes.w1?.accent).toBe("#aa3355"));
		expect(db.workspaceThemes.w1?.logo).toEqual({
			light: "/brand/own",
			dark: null,
		});
		// Without logos of its own the space shows the installation's pair again.
		await user.click(
			screen.getByRole("button", { name: "Quitar: Logo para el modo claro" }),
		);
		expect(pane("dark").querySelector("img")?.getAttribute("src")).toBe(
			"/brand/inst-dark",
		);
		// Both logos, and the loading animation.
		expect(screen.getAllByText("Usa la de la instalación")).toHaveLength(3);
	});

	it("saves its own accent and shows the space's colors to the rest of the app", async () => {
		const { user, db } = await renderApp("/w/acme/settings/appearance", {
			db: { ...adminDb(), workspaces: [makeWorkspace()] },
		});
		const box = await accentBox();
		expect(box).toHaveValue("");
		await user.type(box, "#aa3344");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)?.body).toEqual({ accent: "#aa3344" }),
		);
		await waitFor(() => expect(db.workspaceThemes.w1?.accent).toBe("#aa3344"));
	});
});

describe("keyboard and accessibility", () => {
	it("every control is reachable and works with the keyboard", async () => {
		const { user, db } = await open();
		const box = await accentBox();
		box.focus();
		await user.keyboard("{Control>}a{/Control}#aa3344");
		expect(box).toHaveValue("#aa3344");
		// The suggestions are one tab stop; arrows move inside it.
		const suggestions = screen.getByRole("radiogroup", {
			name: "Colores sugeridos",
		});
		const first = within(suggestions).getAllByRole("radio")[0];
		first?.focus();
		await user.keyboard("{ArrowRight}");
		expect(within(suggestions).getAllByRole("radio")[1]).toHaveFocus();
		// Selects open and choose with the keyboard.
		const icon = screen.getByRole("combobox", { name: "Icono de Baja" });
		icon.focus();
		await user.keyboard("{Enter}");
		await user.keyboard("{ArrowDown}{Enter}");
		// The form submits with Enter in the name field.
		const name = screen.getByLabelText(/Nombre de la instalación/);
		name.focus();
		await user.keyboard("x{Enter}");
		await waitFor(() => expect(writes(db)).toHaveLength(1));
		const body = writes(db)[0]?.body as {
			accent: string;
			name: string;
			priorities: { low: { icon: string } };
		};
		// The arrow selected the second suggestion (red) and the preview and the draft followed.
		expect(body.accent).toBe(PALETTE.light.red.color);
		expect(body.name).toBe("Acme HQx");
		expect(body.priorities.low.icon).not.toBe("bars-1");
	});

	it("has no accessibility violations, in light and in dark", async () => {
		const { user } = await open();
		await expectNoA11yViolations();
		const box = await accentBox();
		await user.clear(box);
		await user.type(box, "#ffff00");
		await screen.findByText(/Ajustamos tu color/);
		document.documentElement.dataset.theme = "dark";
		try {
			await expectNoA11yViolations();
		} finally {
			delete document.documentElement.dataset.theme;
		}
	});
});

describe("in English", () => {
	it("speaks English", async () => {
		await renderApp("/admin/appearance", {
			db: { ...adminDb(), users: [{ ...ana, locale: "en" }, beto] },
			locale: "en",
		});
		expect(await screen.findByLabelText("Accent color")).toBeInTheDocument();
		expect(screen.getByText("Light mode")).toBeInTheDocument();
		expect(
			screen.getByRole("checkbox", {
				name: "Tint backgrounds with the accent",
			}),
		).toHaveAccessibleDescription(/Turn it off for neutral grays/);
	});
});

describe("round 1", () => {
	it("a refetch that brings another admin's change does not turn Save on or revert it", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
		try {
			const { user, db } = await open();
			const reads = () =>
				db.reads.filter((r) => r === "/admin/appearance").length;
			const before = reads();
			// Another admin saves while this tab is open; the tab comes back to the foreground later.
			db.theme = makeTheme({ accent: "#2f6bd8", version: 1 });
			vi.setSystemTime(Date.now() + 60_000);
			await act(async () => {
				window.dispatchEvent(new Event("visibilitychange"));
			});
			await waitFor(() => expect(reads()).toBeGreaterThan(before));
			expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
			const name = screen.getByLabelText(/Nombre de la instalación/);
			await user.clear(name);
			await user.type(name, "Another name");
			await user.click(screen.getByRole("button", { name: "Guardar" }));
			await waitFor(() => expect(writes(db)).toHaveLength(1));
			expect(writes(db)[0]?.body).toEqual({ name: "Another name" });
			expect(db.theme.accent).toBe("#2f6bd8");
		} finally {
			vi.useRealTimers();
		}
	});

	it("keyboard focus stays in the form when Save and Discard disable themselves", async () => {
		const { user } = await open();
		const name = screen.getByLabelText(/Nombre de la instalación/);
		await user.type(name, "x");
		await user.click(screen.getByRole("button", { name: "Descartar cambios" }));
		expect(screen.getByRole("form")).toHaveFocus();
		await user.type(name, "y");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await screen.findByText("Guardado");
		expect(screen.getByRole("form")).toHaveFocus();
	});

	it("'Use the installation's' keeps focus too, and Discard clears a stale logo message", async () => {
		const { user } = await renderApp("/w/acme/settings/appearance", {
			db: {
				...adminDb(),
				workspaceAppearance: {
					w1: {
						accent: "#aa3344",
						logoLightId: null,
						logoDarkId: null,
						loadingAnimationId: null,
						tintBackgrounds: null,
					},
				},
			},
		});
		await accentBox();
		fireEvent.change(screen.getByLabelText(/Logo para el modo claro/), {
			target: {
				files: [
					file(
						"animado.gif",
						"image/gif",
						[0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
					),
				],
			},
		});
		expect(
			await screen.findByText("Usa una imagen PNG, JPEG o WebP"),
		).toBeInTheDocument();
		await user.click(
			screen.getByRole("button", { name: "Usar los de la instalación" }),
		);
		expect(screen.queryByText("Usa una imagen PNG, JPEG o WebP")).toBeNull();
		expect(screen.getByRole("form")).toHaveFocus();
	});

	it("Discard clears a stale logo message", async () => {
		const { user } = await open();
		await user.type(screen.getByLabelText(/Nombre de la instalación/), "x");
		fireEvent.change(screen.getByLabelText(/Logo para el modo claro/), {
			target: { files: [file("large.png", "image/png", PNG, 600 * 1024)] },
		});
		await screen.findByText("El archivo pesa más de 512 KB");
		await user.click(screen.getByRole("button", { name: "Descartar cambios" }));
		expect(screen.queryByText("El archivo pesa más de 512 KB")).toBeNull();
	});

	it("the space page has no accessibility violations", async () => {
		await renderApp("/w/acme/settings/appearance", { db: adminDb() });
		await accentBox();
		await expectNoA11yViolations();
	});
});
