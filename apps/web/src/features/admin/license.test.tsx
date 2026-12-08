import {
	LICENSE_PROBLEMS,
	type LicenseProblem,
	type LicenseStatus,
} from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { activateLocale } from "../../i18n";
import en from "../../i18n/en";
import es from "../../i18n/es";
import { makeInstance, makeUser } from "../../testing/fixtures";
import {
	type FakeLicense,
	makeFakeLicense,
} from "../../testing/licenseHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser({ isInstanceAdmin: true });
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

const KEY = "PULSO1.eyJ2IjoxfQ.test-signature-a1b2c3";
const LICENSE = {
	buyer: "Acme Studio",
	edition: "pro",
	updatesUntil: "2027-01-01",
	expired: false,
} as const;
const ACTIVE: NonNullable<LicenseStatus["module"]> = {
	id: "sample",
	version: "1.2.0",
	pulso: "1.3",
	publishedAt: "2026-11-01",
	state: "active",
	problem: null,
	detail: null,
};

/** Ana runs the installation; `license` is what the fake server has. */
const open = (
	license: Partial<FakeLicense> = {},
	options: { locale?: "en"; version?: string } = {},
) =>
	renderApp("/admin/license", {
		db: {
			users: [options.locale ? { ...ana, locale: options.locale } : ana, beto],
			license: makeFakeLicense(license),
			instance: makeInstance({ version: options.version ?? "1.3.2" }),
		},
		...(options.locale ? { locale: options.locale } : {}),
	});

const heading = () =>
	screen.findByRole("heading", { name: "Licencia", level: 2 });
/** The page with its data: the key's part is drawn. */
const loaded = () =>
	screen.findByRole("heading", { name: "Clave de licencia", level: 3 });
const keyBox = () =>
	screen.getByRole("textbox", { name: /clave de licencia/i });
const moduleInput = () => screen.getByLabelText(/Subir/);
const fileOf = (text: string, name = "module.pulsomod") =>
	new File([text], name, { type: "application/octet-stream" });
/** A calendar day as the page writes it: always with its year. */
const fullDate = (locale: string, y: number, m: number, d: number) =>
	new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(Date.UTC(y, m, d));
const calls = (db: { calls: { method: string; path: string }[] }) =>
	db.calls.filter((c) => c.path.startsWith("/admin/license"));

describe("who sees the license page", () => {
	it("an installation admin has a Licencia tab, before the module's tabs", async () => {
		const { user, path } = await renderApp("/admin/people", {
			db: { users: [ana, beto] },
		});
		const nav = await screen.findByRole("navigation", {
			name: "Secciones de administración",
		});
		expect(
			within(nav)
				.getAllByRole("link")
				.map((l) => l.textContent),
		).toEqual(["Personas", "Espacios", "Apariencia", "Correo", "Licencia"]);
		await user.click(within(nav).getByRole("link", { name: "Licencia" }));
		expect(path()).toBe("/admin/license");
		expect(await heading()).toBeInTheDocument();
		expect(await loaded()).toBeInTheDocument();
	});

	it("anyone else gets the not-found page and nothing is read", async () => {
		const { db } = await renderApp("/admin/license", {
			db: { users: [{ ...ana, isInstanceAdmin: false }, beto] },
		});
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
		expect(db.reads).not.toContain("/admin/license");
	});
});

// The module's detail comes in the language of the request (`Accept-Language`).
describe("the language", () => {
	it("a switch asks for the page again, and keeps it on screen meanwhile", async () => {
		const status = { license: { ...LICENSE, last6: "a1b2c3" }, module: null };
		const { db } = await open({ status });
		await screen.findByText("Acme Studio");
		// What the server says next shows only if the page asks again.
		db.license.status = {
			...status,
			license: { ...status.license, buyer: "Acme Again" },
		};
		await act(() => activateLocale("en"));
		// The page stays drawn while the answer is on its way (no loading flash).
		expect(
			screen.getByRole("heading", {
				name: en["admin.license.key.title"],
				level: 3,
			}),
		).toBeVisible();
		expect(await screen.findByText("Acme Again")).toBeVisible();
	});
});

describe("the license key", () => {
	it("pasted, it shows its buyer, edition, end of updates and last 6, never the key", async () => {
		const { user, db } = await open({ keys: { [KEY]: LICENSE } });
		await loaded();
		expect(
			screen.getByText("Esta instalación no tiene una clave de licencia."),
		).toBeInTheDocument();
		await user.type(keyBox(), `  ${KEY}  `);
		await user.click(screen.getByRole("button", { name: "Guardar clave" }));

		expect(
			await screen.findByText("Se guardó la clave de licencia"),
		).toBeInTheDocument();
		const facts = screen.getByRole("group", { name: "Clave de licencia" });
		expect(within(facts).getByText("Acme Studio")).toBeInTheDocument();
		expect(within(facts).getByText("Pro")).toBeInTheDocument();
		expect(
			within(facts).getByText(fullDate("es", 2027, 0, 1)),
		).toBeInTheDocument();
		expect(within(facts).getByText(`…${KEY.slice(-6)}`)).toBeInTheDocument();
		// The box is empty again and the key is nowhere on the page.
		expect(keyBox()).toHaveValue("");
		expect(document.body.textContent).not.toContain(KEY);
		expect(calls(db)).toEqual([
			{ method: "PUT", path: "/admin/license/key", body: undefined },
		]);
	});

	it("updates that ended are said, and nothing stops", async () => {
		await open({
			status: {
				license: { ...LICENSE, expired: true, last6: "a1b2c3" },
				module: ACTIVE,
			},
		});
		expect(
			await screen.findByText(
				"Tu periodo de actualizaciones terminó. Lo que está instalado sigue funcionando.",
			),
		).toBeInTheDocument();
		expect(screen.getByText("Activo")).toBeInTheDocument();
	});

	it("a key that is refused says why, and the box keeps it to fix", async () => {
		const { user } = await open();
		await loaded();
		await user.type(keyBox(), "not-a-key");
		await user.click(screen.getByRole("button", { name: "Guardar clave" }));
		expect(
			await screen.findByText(
				"El archivo o la clave no tiene el formato esperado.",
			),
		).toBeInTheDocument();
		expect(keyBox()).toHaveValue("not-a-key");
		expect(keyBox()).toHaveAttribute("aria-invalid", "true");
	});

	it("an empty box is not sent", async () => {
		const { user, db } = await open();
		await loaded();
		await user.click(screen.getByRole("button", { name: "Guardar clave" }));
		expect(
			await screen.findByText("Este campo es obligatorio", { exact: false }),
		).toBeInTheDocument();
		expect(calls(db)).toEqual([]);
	});

	it("removing it asks first; cancel sends nothing and gives the focus back", async () => {
		const { user, db } = await open({
			status: { license: { ...LICENSE, last6: "a1b2c3" }, module: ACTIVE },
		});
		await loaded();
		const remove = screen.getByRole("button", { name: "Quitar clave" });
		await user.click(remove);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Quitar la clave de licencia?",
		});
		expect(dialog).toHaveTextContent(/El módulo instalado se desactiva/);
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(remove).toHaveFocus());
		expect(calls(db)).toEqual([]);

		await user.click(remove);
		const again = await screen.findByRole("dialog");
		await user.click(
			within(again).getByRole("button", { name: "Quitar clave" }),
		);
		expect(
			await screen.findByText("Se quitó la clave de licencia"),
		).toBeInTheDocument();
		expect(calls(db)).toEqual([
			{ method: "DELETE", path: "/admin/license/key", body: undefined },
		]);
		expect(screen.queryByRole("button", { name: "Quitar clave" })).toBeNull();
		expect(screen.getByText("Inactivo")).toBeInTheDocument();
		expect(
			screen.getByText(
				"Falta una clave de licencia válida para activar el módulo.",
			),
		).toBeInTheDocument();
	});

	it("removing it with no module installed speaks of the key alone", async () => {
		const { user } = await open({
			status: { license: { ...LICENSE, last6: "a1b2c3" }, module: null },
		});
		await loaded();
		await user.click(screen.getByRole("button", { name: "Quitar clave" }));
		const dialog = await screen.findByRole("dialog", {
			name: "¿Quitar la clave de licencia?",
		});
		expect(dialog).toHaveTextContent(/clave/);
		expect(dialog).not.toHaveTextContent(/módulo/i);
	});
});

describe("the module", () => {
	it("uploaded, it is active at once and the installation is read again", async () => {
		const { user, db } = await open({
			status: { license: { ...LICENSE, last6: "a1b2c3" }, module: null },
			modules: { "good-module": ACTIVE },
		});
		await loaded();
		expect(
			screen.getByText("No hay ningún módulo instalado."),
		).toBeInTheDocument();
		const instanceReads = db.reads.filter((r) => r === "/instance").length;
		await user.upload(moduleInput(), fileOf("good-module"));

		expect(await screen.findByText("Se activó el módulo")).toBeInTheDocument();
		const facts = screen.getByRole("group", { name: "Módulo" });
		expect(within(facts).getByText("sample")).toBeInTheDocument();
		expect(within(facts).getByText("1.2.0")).toBeInTheDocument();
		expect(within(facts).getByText("Activo")).toBeInTheDocument();
		await waitFor(() =>
			expect(db.reads.filter((r) => r === "/instance").length).toBeGreaterThan(
				instanceReads,
			),
		);
		expect(db.instance.extension).toEqual({
			id: "sample",
			version: "1.2.0",
			web: null,
		});
		expect(screen.getByLabelText("Subir otra versión")).toBeInTheDocument();
	});

	it("kept inactive, it says why", async () => {
		const { user } = await open({
			modules: {
				"no-key": { ...ACTIVE, state: "inactive", problem: "no_license" },
			},
		});
		await loaded();
		await user.upload(moduleInput(), fileOf("no-key"));
		expect(
			await screen.findByText("Se guardó el módulo, pero no está activo"),
		).toBeInTheDocument();
		expect(screen.getByText("Inactivo")).toBeInTheDocument();
		expect(
			screen.getByText(
				"Falta una clave de licencia válida para activar el módulo.",
			),
		).toBeInTheDocument();
	});

	it("for another version, it says which one to download (the Pulso that runs)", async () => {
		const { user } = await open({
			modules: { another: { problem: "other_version" } },
		});
		await loaded();
		await user.upload(moduleInput(), fileOf("another"));
		expect(
			await screen.findByText(
				"Descarga el módulo Pro para la versión 1.3 desde tu cuenta de Polar y súbelo aquí",
			),
		).toBeInTheDocument();
	});

	it("published after the updates, it says so word for word", async () => {
		const { user } = await open({
			modules: { late: { problem: "after_updates" } },
		});
		await loaded();
		await user.upload(moduleInput(), fileOf("late"));
		expect(
			await screen.findByText(
				"Este módulo salió después de tu periodo de actualizaciones. Usa el módulo anterior o renueva.",
			),
		).toBeInTheDocument();
	});

	it("that does not load, it shows the server's detail", async () => {
		const { user } = await open({
			modules: {
				broken: { problem: "load_failed", detail: "setup threw: no database" },
			},
		});
		await loaded();
		await user.upload(moduleInput(), fileOf("broken"));
		expect(
			await screen.findByText("El módulo no se pudo cargar ni activar."),
		).toBeInTheDocument();
		expect(
			screen.getByText("Detalle: setup threw: no database"),
		).toBeInTheDocument();
	});

	it.each([
		[
			"the server",
			{ code: "too_large", message: "La petición es demasiado grande" },
		],
		// A proxy's own page: no code of Pulso's, only the status says it.
		["a proxy before it", { code: "", message: "" }],
	])("413 from %s reads as too large", async (_, body) => {
		const { user, db } = await open();
		db.failures["POST /admin/license/module"] = { status: 413, ...body };
		await loaded();
		await user.upload(moduleInput(), fileOf("whatever"));
		expect(
			await screen.findByText("El archivo supera el máximo de 10 MB."),
		).toBeInTheDocument();
	});

	it("a file over 10 MB is refused here, without sending it", async () => {
		const { user, db } = await open();
		await loaded();
		const big = new File(
			[new Uint8Array(10 * 1024 * 1024 + 1)],
			"large.pulsomod",
		);
		await user.upload(moduleInput(), big);
		expect(
			await screen.findByText("El archivo supera el máximo de 10 MB."),
		).toBeInTheDocument();
		expect(calls(db)).toEqual([]);
	});

	it("kept inactive is refused while another one is active (C13): the active one stays", async () => {
		const { user } = await open({
			status: { license: { ...LICENSE, last6: "a1b2c3" }, module: ACTIVE },
			modules: {
				late: {
					...ACTIVE,
					version: "1.3.0",
					state: "inactive",
					problem: "after_updates",
				},
			},
		});
		await loaded();
		await user.upload(moduleInput(), fileOf("late"));
		expect(
			await screen.findByText(
				"Este módulo salió después de tu periodo de actualizaciones. Usa el módulo anterior o renueva.",
			),
		).toBeInTheDocument();
		const facts = screen.getByRole("group", { name: "Módulo" });
		expect(within(facts).getByText("1.2.0")).toBeInTheDocument();
		expect(within(facts).getByText("Activo")).toBeInTheDocument();
	});

	it.each([
		["the module is removed", "Quitar módulo"],
		["the key is removed", "Quitar clave"],
		["another key is saved", null],
	])("a refused upload's error goes once %s", async (_, removal) => {
		const { user } = await open({
			status: { license: { ...LICENSE, last6: "a1b2c3" }, module: ACTIVE },
			keys: { [KEY]: LICENSE },
			modules: {
				broken: { problem: "load_failed", detail: "setup threw: no database" },
			},
		});
		await loaded();
		await user.upload(moduleInput(), fileOf("broken"));
		expect(
			await screen.findByText("Detalle: setup threw: no database"),
		).toBeInTheDocument();
		if (removal) {
			await user.click(screen.getByRole("button", { name: removal }));
			await user.click(
				within(await screen.findByRole("dialog")).getByRole("button", {
					name: removal,
				}),
			);
		} else {
			await user.type(keyBox(), KEY);
			await user.click(screen.getByRole("button", { name: "Guardar clave" }));
			await screen.findByText("Se guardó la clave de licencia");
		}
		await waitFor(() =>
			expect(
				screen.queryByText("Detalle: setup threw: no database"),
			).toBeNull(),
		);
		expect(
			screen.queryByText("El módulo no se pudo cargar ni activar."),
		).toBeNull();
	});

	it("removing it asks first and says the data stay", async () => {
		const { user, db } = await open({
			status: { license: { ...LICENSE, last6: "a1b2c3" }, module: ACTIVE },
		});
		await loaded();
		const remove = screen.getByRole("button", { name: "Quitar módulo" });
		await user.click(remove);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Quitar el módulo?",
		});
		expect(dialog).toHaveTextContent(/Sus datos se conservan/);
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(remove).toHaveFocus());
		expect(calls(db)).toEqual([]);

		await user.click(remove);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Quitar módulo",
			}),
		);
		expect(await screen.findByText("Se quitó el módulo")).toBeInTheDocument();
		expect(calls(db)).toEqual([
			{ method: "DELETE", path: "/admin/license/module", body: undefined },
		]);
		expect(
			screen.getByText("No hay ningún módulo instalado."),
		).toBeInTheDocument();
		expect(db.instance.extension).toBeNull();
	});

	it("turned off by the environment, it says how to turn it on", async () => {
		await open({
			status: {
				license: { ...LICENSE, last6: "a1b2c3" },
				module: { ...ACTIVE, state: "disabled" },
			},
		});
		expect(
			await screen.findByText("Desactivado por el entorno"),
		).toBeInTheDocument();
		expect(screen.getByText(/PULSO_EXTENSION_DISABLED=1/)).toBeInTheDocument();
	});

	it("a saved file that no longer verifies shows its problem, with no name", async () => {
		await open({
			status: {
				license: null,
				module: {
					id: null,
					version: null,
					pulso: null,
					publishedAt: null,
					state: "inactive",
					problem: "malformed",
					detail: null,
				},
			},
		});
		expect(await screen.findByText("Sin identificar")).toBeInTheDocument();
		expect(
			screen.getByText("El archivo o la clave no tiene el formato esperado."),
		).toBeInTheDocument();
	});
});

describe("every problem has its words", () => {
	const key = (p: LicenseProblem) => `admin.license.problem.${p}` as const;

	it("in Spanish and in English, the two texts of the spec word for word", () => {
		for (const p of LICENSE_PROBLEMS) {
			expect(es[key(p)], p).toBeTruthy();
			expect(en[key(p)], p).toBeTruthy();
		}
		expect(es["admin.license.problem.other_version"]).toBe(
			"Descarga el módulo Pro para la versión {version} desde tu cuenta de Polar y súbelo aquí",
		);
		expect(es["admin.license.problem.after_updates"]).toBe(
			"Este módulo salió después de tu periodo de actualizaciones. Usa el módulo anterior o renueva.",
		);
	});

	it("in English the page and its problems read in English", async () => {
		const { user } = await open(
			{ modules: { another: { problem: "other_version" } } },
			{ locale: "en", version: "2.0.0" },
		);
		expect(
			await screen.findByRole("heading", { name: "License", level: 2 }),
		).toBeInTheDocument();
		await screen.findByRole("heading", { name: "License key", level: 3 });
		await user.upload(screen.getByLabelText(/Upload/), fileOf("another"));
		expect(
			await screen.findByText(
				"Download the Pro module for version 2.0 from your Polar account and upload it here",
			),
		).toBeInTheDocument();
	});
});

describe("accessibility", () => {
	it("has no violations with nothing installed", async () => {
		await open();
		await loaded();
		await expectNoA11yViolations();
	});

	it("has no violations with a key and a module that failed", async () => {
		await open({
			status: {
				license: { ...LICENSE, last6: "a1b2c3" },
				module: {
					...ACTIVE,
					state: "inactive",
					problem: "load_failed",
					detail: "x",
				},
			},
		});
		await screen.findByText("Detalle: x");
		await expectNoA11yViolations();
	});
});

describe("the pro edition is named Pro", () => {
	it("reads exactly Pro in Spanish and in English", () => {
		expect(es["admin.license.edition.pro"]).toBe("Pro");
		expect(en["admin.license.edition.pro"]).toBe("Pro");
	});

	it("shows Pro on the page in English, never the old long names", async () => {
		await open(
			{ status: { license: { ...LICENSE, last6: "a1b2c3" }, module: ACTIVE } },
			{ locale: "en" },
		);
		await screen.findByRole("heading", { name: "License", level: 2 });
		await screen.findByRole("heading", { name: "License key", level: 3 });
		const facts = screen.getByRole("group", { name: "License key" });
		expect(within(facts).getByText("Pro")).toBeInTheDocument();
		expect(document.body.textContent).not.toMatch(/Prof(esion|ession)al/);
	});

	it("is the only text besides the two spec texts that says Pro (closed list)", () => {
		const allowed = new Set([
			"admin.license.edition.pro",
			"admin.license.problem.other_version",
		]);
		for (const [name, dict] of [
			["es", es],
			["en", en],
		] as const) {
			const hits = Object.entries(dict)
				.filter(([, v]) => /\bPro\b/.test(String(v)))
				.map(([k]) => k)
				.filter((k) => !allowed.has(k));
			expect(hits, name).toEqual([]);
		}
	});
});
