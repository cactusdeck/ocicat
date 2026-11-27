import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { activateLocale } from "../../i18n";
import { makeMember, makeTheme, makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { LoginPreview } from "./LoginPreview";

const ana = makeUser({ isInstanceAdmin: true });
const adminDb = (over: Record<string, unknown> = {}) => ({
	users: [ana],
	members: { w1: [makeMember(ana, "admin")] },
	...over,
});

/** A PNG's signature and IHDR (64 × 64): the server reads the size from it and caps it. */
const PNG = [
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
	0x52, 0, 0, 0, 64, 0, 0, 0, 64, 8, 6, 0, 0, 0, 0, 0, 0, 0,
];
const MB = 1024 * 1024;
const png = (name: string, size: number) => {
	const data = new Uint8Array(size);
	data.set(PNG);
	return new File([data], name, { type: "image/png" });
};

const FIELD = /^Imagen de la pantalla de inicio de sesión/;
const preview = () => {
	const el = document.querySelector<HTMLElement>("[data-login-preview]");
	if (!el) throw new Error("no sign-in preview");
	return el;
};
const writes = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method !== "GET");

async function open(db = adminDb()) {
	const view = await renderApp("/admin/appearance", { db });
	await screen.findByLabelText(FIELD);
	return view;
}

describe("the sign-in image in Administration → Appearance", () => {
	it("uploads a 1.5 MB image as a sign-in image, previews it and saves its id", async () => {
		const { user, db } = await open();
		expect(preview().querySelector("img")).toBeNull();
		fireEvent.change(screen.getByLabelText(FIELD), {
			target: { files: [png("portada.png", 1.5 * MB)] },
		});
		await waitFor(() =>
			expect(preview().querySelector("img")?.getAttribute("src")).toMatch(
				/^\/brand\/brand\d+$/,
			),
		);
		expect(writes(db)).toEqual([
			{
				method: "POST",
				path: "/admin/appearance/assets?purpose=login",
				body: { size: 1.5 * MB },
			},
		]);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)).toMatchObject({
				path: "/admin/appearance",
				body: { loginImageId: expect.stringMatching(/^brand/) },
			}),
		);
		// What the entry screens read.
		expect(db.theme.loginImage).toMatch(/^\/brand\/brand\d+$/);
	});

	it("Remove clears it, the preview goes back to the plain card and saving sends null", async () => {
		const { user, db } = await open(
			adminDb({ theme: makeTheme({ loginImage: "/brand/old" }) }),
		);
		expect(preview().querySelector("img")?.getAttribute("src")).toBe(
			"/brand/old",
		);
		await user.click(
			screen.getByRole("button", {
				name: "Quitar: Imagen de la pantalla de inicio de sesión",
			}),
		);
		expect(preview().querySelector("img")).toBeNull();
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)?.body).toEqual({ loginImageId: null }),
		);
		expect(db.theme.loginImage).toBeNull();
	});

	it("a file over 2 MB says «máximo 2 MB» and sends nothing", async () => {
		const { db } = await open();
		fireEvent.change(screen.getByLabelText(FIELD), {
			target: { files: [png("enorme.png", 2 * MB + 1)] },
		});
		expect(await screen.findByText(/máximo 2 MB/)).toBeInTheDocument();
		expect(screen.getByLabelText(FIELD)).toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(writes(db)).toEqual([]);
	});

	it("saving the accent leaves the image alone", async () => {
		const { user, db } = await open(
			adminDb({ theme: makeTheme({ loginImage: "/brand/old" }) }),
		);
		const box = await screen.findByLabelText("Color de acento");
		await user.clear(box);
		await user.type(box, "#2f6bd8");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(writes(db).at(-1)?.body).toEqual({ accent: "#2f6bd8" }),
		);
		expect(db.theme.loginImage).toBe("/brand/old");
	});

	it("a space's appearance has no sign-in image", async () => {
		await renderApp("/w/acme/settings/appearance", { db: adminDb() });
		await screen.findByLabelText("Color de acento");
		expect(screen.queryByLabelText(FIELD)).toBeNull();
	});

	it("warns that the image is public and that a photo may carry where it was taken", async () => {
		await open();
		expect(
			screen.getByText(
				/Es pública: una foto puede llevar dentro el lugar donde se hizo \(EXIF\); quítalo antes de subirla\./,
			),
		).toBeInTheDocument();
		expect(
			screen.getByText(/de hasta 2 MB y 8000 × 8000 píxeles/),
		).toBeInTheDocument();
	});

	it("has no accessibility violations, and says it in English too", async () => {
		await open(adminDb({ theme: makeTheme({ loginImage: "/brand/old" }) }));
		await expectNoA11yViolations();
		await renderApp("/admin/appearance", {
			db: adminDb({ users: [{ ...ana, locale: "en" }] }),
			locale: "en",
		});
		expect(
			await screen.findAllByLabelText(/Sign-in screen image/),
		).not.toHaveLength(0);
	});
});

describe("LoginPreview", () => {
	it("with an image: the image beside the card, decorative", async () => {
		await activateLocale("es");
		render(<LoginPreview image="/brand/b1" />);
		const el = preview();
		expect(el).toHaveAttribute("aria-hidden", "true");
		const img = el.querySelector("img");
		expect(img).toHaveAttribute("src", "/brand/b1");
		expect(img).toHaveAttribute("alt", "");
	});

	it("without one: only the card, as the screens look today", async () => {
		await activateLocale("es");
		render(<LoginPreview image={null} />);
		expect(preview().querySelector("img")).toBeNull();
	});
});
