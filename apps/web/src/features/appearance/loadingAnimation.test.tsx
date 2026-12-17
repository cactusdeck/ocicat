import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../../i18n";
import {
	makeMember,
	makeTheme,
	makeUser,
	makeWorkspace,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { themedQueries } from "../../testing/themedQueries";
import { LoadingArea } from "../../ui";
import { ScreenLoading } from "../auth/guards";

const ana = makeUser({ isInstanceAdmin: true });
const adminDb = (over: Record<string, unknown> = {}) => ({
	users: [ana],
	members: { w1: [makeMember(ana, "admin")] },
	...over,
});

/** A GIF89a header (64 × 64) and its trailer: the server reads the size from it and caps it. */
const GIF = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 64, 0, 64, 0, 0, 0, 0, 0x3b];
const MB = 1024 * 1024;
const gif = (name: string, size: number) => {
	const data = new Uint8Array(size);
	data.set(GIF);
	return new File([data], name, { type: "image/gif" });
};

const FIELD = /^Animación de carga/;
const preview = () => {
	const el = document.querySelector<HTMLElement>("[data-loading-preview]");
	if (!el) throw new Error("no loading preview");
	return el;
};
const writes = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method !== "GET");

/** The image a loader draws, or null when it draws the cat (or the still mark). */
const drawn = (root: ParentNode = document) =>
	root.querySelector("[data-loading-custom]")?.getAttribute("src") ?? null;

beforeAll(() => activateLocale("es"));
afterEach(() => {
	vi.unstubAllGlobals();
});

describe("the loaders show the uploaded animation", () => {
	const instance = { version: 4, loadingAnimation: "/brand/anim" };

	it("the installation's animation replaces the CSS mark in the loaders", () => {
		render(<LoadingArea visible />, {
			wrapper: themedQueries({ instance }).wrapper,
		});
		const status = screen.getByRole("status", { name: "Cargando" });
		expect(drawn(status)).toBe("/brand/anim?v=4");
		expect(status.querySelector("img")).toHaveAttribute("alt", "");
		expect(status.querySelector("polygon")).toBeNull();
	});

	it("without one, the cat stays", () => {
		render(<LoadingArea visible />, { wrapper: themedQueries().wrapper });
		const status = screen.getByRole("status", { name: "Cargando" });
		expect(drawn(status)).toBeNull();
		expect(status.querySelectorAll("polygon")).toHaveLength(5);
	});

	it("inside a space its own animation shows in the main area and the task sheet; the sign-in screen keeps the installation's", () => {
		const { wrapper } = themedQueries({
			instance,
			spaces: {
				w1: { loadingAnimation: "/brand/own" },
				w2: { loadingAnimation: "/brand/anim" },
			},
		});
		const { container: main } = render(
			<LoadingArea visible workspaceId="w1" />,
			{ wrapper },
		);
		expect(drawn(main)).toBe("/brand/own?v=4");
		// A space that inherits shows the installation's.
		const { container: other } = render(
			<LoadingArea visible workspaceId="w2" />,
			{ wrapper },
		);
		expect(drawn(other)).toBe("/brand/anim?v=4");
		// Before sign-in there is no space: the installation's.
		const { container: entry } = render(<ScreenLoading visible />, {
			wrapper,
		});
		expect(drawn(entry)).toBe("/brand/anim?v=4");
	});

	it("under reduced motion the static brand mark shows instead of the animation", () => {
		vi.stubGlobal("matchMedia", (query: string) => ({
			matches: query.includes("prefers-reduced-motion"),
			media: query,
			addEventListener() {},
			removeEventListener() {},
		}));
		render(<LoadingArea visible />, {
			wrapper: themedQueries({
				instance: { ...instance, logo: { light: "/brand/logo", dark: null } },
			}).wrapper,
		});
		const status = screen.getByRole("status", { name: "Cargando" });
		expect(drawn(status)).toBeNull();
		const still = status.querySelector("[data-loading-still]");
		expect(still?.querySelector("img")).toHaveAttribute("src", "/brand/logo");
		// Still the loader: it says it is loading, once.
		expect(screen.getAllByRole("status")).toHaveLength(1);
	});
});

async function open(db = adminDb()) {
	const view = await renderApp("/admin/appearance", { db });
	await screen.findByLabelText(FIELD);
	return view;
}

describe("the loading animation in Administration → Appearance", () => {
	it("the field previews, uploads with purpose loading and saves loadingAnimationId", async () => {
		const { user, db } = await open();
		// The preview plays the cat until there is an image.
		expect(drawn(preview())).toBeNull();
		expect(preview().querySelectorAll("polygon")).toHaveLength(5);
		expect(screen.getByText("Sin imagen: el gato animado")).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText(FIELD), {
			target: { files: [gif("spinner.gif", 0.9 * MB)] },
		});
		await waitFor(() =>
			expect(drawn(preview())).toMatch(/^\/brand\/brand\d+$/),
		);
		expect(writes(db)).toEqual([
			{
				method: "POST",
				path: "/admin/appearance/assets?purpose=loading",
				body: { size: Math.floor(0.9 * MB) },
			},
		]);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)).toMatchObject({
				path: "/admin/appearance",
				body: { loadingAnimationId: expect.stringMatching(/^brand/) },
			}),
		);
		expect(db.theme.loadingAnimation).toMatch(/^\/brand\/brand\d+$/);
	});

	it("a file over 1 MB is refused before uploading", async () => {
		const { db } = await open();
		fireEvent.change(screen.getByLabelText(FIELD), {
			target: { files: [gif("huge.gif", MB + 1)] },
		});
		expect(
			await screen.findByText("El archivo pesa más de 1 MB"),
		).toBeInTheDocument();
		expect(screen.getByLabelText(FIELD)).toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(writes(db)).toEqual([]);
	});

	it("explains the formats and the size, and has no accessibility violations", async () => {
		await open(
			adminDb({ theme: makeTheme({ loadingAnimation: "/brand/anim" }) }),
		);
		expect(
			screen.getByText(
				/GIF, WebP o PNG animado .* de hasta 1 MB; SVG y Lottie no sirven/,
			),
		).toBeInTheDocument();
		expect(drawn(preview())).toBe("/brand/anim");
		await expectNoA11yViolations();
	});
});

describe("a space's loading animation", () => {
	const spaceDb = () =>
		adminDb({
			workspaces: [makeWorkspace()],
			theme: makeTheme({ loadingAnimation: "/brand/inst" }),
			workspaceAppearance: {
				w1: {
					accent: null,
					logoLightId: null,
					logoDarkId: null,
					loadingAnimationId: "own",
					tintBackgrounds: null,
				},
			},
			brandAssets: {
				own: { workspaceId: "w1", contentType: "image/gif" },
				inst: { workspaceId: null, contentType: "image/gif" },
			},
			workspaceThemes: {
				w1: makeTheme({ workspaceId: "w1", loadingAnimation: "/brand/own" }),
			},
		});

	it("a space's «Usar los de la instalación» clears its animation", async () => {
		const { user, db } = await renderApp("/w/acme/settings/appearance", {
			db: spaceDb(),
		});
		await screen.findByLabelText(FIELD);
		expect(drawn(preview())).toBe("/brand/own");
		await user.click(
			screen.getByRole("button", { name: "Usar los de la instalación" }),
		);
		// The preview now plays what it inherits.
		expect(drawn(preview())).toBe("/brand/inst");
		const field = preview().parentElement as HTMLElement;
		expect(
			within(field).getByText("Usa la de la instalación"),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)).toMatchObject({
				method: "PATCH",
				path: "/workspaces/w1/appearance",
				body: { loadingAnimationId: null },
			}),
		);
		expect(db.workspaceThemes.w1).toBeUndefined();
	});

	it("a space uploads its own with purpose loading", async () => {
		const { db } = await renderApp("/w/acme/settings/appearance", {
			db: adminDb({ workspaces: [makeWorkspace()] }),
		});
		await screen.findByLabelText(FIELD);
		fireEvent.change(screen.getByLabelText(FIELD), {
			target: { files: [gif("cat.gif", 2048)] },
		});
		await waitFor(() =>
			expect(drawn(preview())).toMatch(/^\/brand\/brand\d+$/),
		);
		expect(writes(db)).toEqual([
			{
				method: "POST",
				path: "/workspaces/w1/appearance/assets?purpose=loading",
				body: { size: 2048 },
			},
		]);
	});
});
