import { readFileSync } from "node:fs";
import {
	IMPORT_MAX_BYTES,
	JIRA_ENGLISH_COLUMNS,
	TRELLO_ARCHIVED_STATUS,
} from "@cactusdeck/pulso-shared";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMember, makeUser } from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import {
	type FakeImportJob,
	makeFakeImport,
	makeFakePreview,
} from "../../testing/importHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const PAGE = "/w/acme/settings/integrations/import";

const open = (db: Partial<FakeDb> = {}, locale?: "en") =>
	renderApp(PAGE, { db, ...(locale ? { locale } : {}) });

const calls = (db: FakeDb, method: string, path?: string) =>
	db.calls.filter(
		(c) => c.method === method && (path === undefined || c.path === path),
	);

const csv = (name = "jira.csv", text = "Summary,Issue key\nHola,WEB-1\n") =>
	new File([text], name, { type: "text/csv" });

/** Moves the fake's import along, as the server's runner would, and says so on the live channel. */
async function advance(
	rt: ReturnType<typeof installRealtime>,
	db: FakeDb,
	id: string,
	change: Partial<FakeImportJob>,
) {
	while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
	const job = db.imports.find((j) => j.id === id);
	if (!job) throw new Error(`no import ${id}`);
	Object.assign(job, change);
	act(() =>
		rt.event({ type: "import", workspaceId: "w1", importId: id, at: 1 }),
	);
}

const review = async () =>
	within(await screen.findByRole("region", { name: "Revisar la importación" }));

describe("where Importar and Exportar live", () => {
	it("are sections of Integraciones, after GitHub", async () => {
		const { user, path } = await renderApp(
			"/w/acme/settings/integrations/webhooks",
		);
		const sub = await screen.findByRole("navigation", {
			name: "Secciones de integraciones",
		});
		expect(
			within(sub)
				.getAllByRole("link")
				.map((a) => a.textContent),
		).toEqual(["Webhooks", "GitHub", "Importar", "Exportar"]);
		await user.click(within(sub).getByRole("link", { name: "Importar" }));
		await waitFor(() => expect(path()).toBe(PAGE));
		expect(
			await screen.findByRole("heading", { level: 2, name: "Importar" }),
		).toBeInTheDocument();
	});

	it("a member is sent away and the page asks nothing", async () => {
		const { path, db } = await renderApp(PAGE, {
			db: {
				members: { w1: [makeMember(ana, "member"), makeMember(beto, "admin")] },
			},
		});
		await waitFor(() => expect(path()).toBe("/w/acme/settings/members"));
		expect(db.reads.some((r) => r.endsWith("/imports"))).toBe(false);
	});
});

describe("choosing the source and the file", () => {
	it("explains how to get the file out of each tool", async () => {
		const { user } = await open();
		const sources = await screen.findByRole("radiogroup", {
			name: "¿De dónde viene?",
		});
		expect(
			within(sources)
				.getAllByRole("radio")
				.map((r) => r.getAttribute("value")),
		).toEqual(["jira", "linear", "trello"]);

		await user.click(screen.getByRole("radio", { name: /Jira/ }));
		let steps = screen.getByRole("list", {
			name: "Cómo sacar el archivo de Jira",
		});
		expect(steps).toHaveTextContent("Exportar Excel CSV (todos los campos)");
		expect(steps).toHaveTextContent(/perfil de Jira en inglés/);
		expect(screen.getByLabelText("Archivo")).toHaveAttribute(
			"accept",
			".csv,text/csv",
		);

		await user.click(screen.getByRole("radio", { name: /Linear/ }));
		steps = screen.getByRole("list", {
			name: "Cómo sacar el archivo de Linear",
		});
		expect(steps).toHaveTextContent("Export CSV");

		await user.click(screen.getByRole("radio", { name: /Trello/ }));
		steps = screen.getByRole("list", {
			name: "Cómo sacar el archivo de Trello",
		});
		expect(steps).toHaveTextContent("Exportar como JSON");
		expect(screen.getByLabelText("Archivo")).toHaveAttribute(
			"accept",
			".json,application/json",
		);
		expect(screen.getByText(/\.json de hasta 25 MB/)).toBeInTheDocument();
	});

	it("checks the file before sending it: kind, size and empty", async () => {
		const { user, db } = await open();
		await user.click(await screen.findByRole("radio", { name: /Jira/ }));
		const input = screen.getByLabelText("Archivo");
		const send = screen.getByRole("button", { name: "Subir y revisar" });

		await user.click(send);
		expect(await screen.findByText("Elige el archivo.")).toBeInTheDocument();

		fireEvent.change(input, {
			target: {
				files: [new File(["{}"], "board.json", { type: "application/json" })],
			},
		});
		await user.click(send);
		expect(
			await screen.findByText(
				"Jira exporta un archivo .csv: elige ese archivo.",
			),
		).toBeInTheDocument();
		expect(input).toHaveAccessibleDescription(/elige ese archivo/);

		const big = csv("big.csv");
		Object.defineProperty(big, "size", { value: IMPORT_MAX_BYTES + 1 });
		fireEvent.change(input, { target: { files: [big] } });
		await user.click(send);
		expect(
			await screen.findByText(
				"El archivo pesa más de 25 MB, el máximo que Pulso importa.",
			),
		).toBeInTheDocument();

		fireEvent.change(input, { target: { files: [csv("empty.csv", "")] } });
		await user.click(send);
		expect(
			await screen.findByText("El archivo está vacío."),
		).toBeInTheDocument();

		expect(calls(db, "POST")).toHaveLength(0);
	});

	it("needs a source first", async () => {
		const { user, db } = await open();
		await user.upload(await screen.findByLabelText("Archivo"), csv());
		await user.click(screen.getByRole("button", { name: "Subir y revisar" }));
		expect(
			await screen.findByText("Elige de dónde viene el archivo."),
		).toBeInTheDocument();
		expect(calls(db, "POST")).toHaveLength(0);
	});

	it("uploads with a progress bar, reads, and shows the review when the server is done", async () => {
		const rt = installRealtime();
		const { user, db } = await open();
		await user.click(await screen.findByRole("radio", { name: /Jira/ }));
		await user.upload(screen.getByLabelText("Archivo"), csv("Jira 2026.csv"));
		await user.click(screen.getByRole("button", { name: "Subir y revisar" }));

		expect(
			await screen.findByRole("heading", { name: "Leyendo Jira 2026.csv…" }),
		).toBeInTheDocument();
		const upload = db.calls.find((c) => c.path === "/workspaces/w1/imports");
		expect(upload?.body).toMatchObject({
			source: "jira",
			name: "Jira 2026.csv",
		});
		const id = db.imports[0]?.id ?? "";
		expect(db.imports[0]?.state).toBe("uploaded");

		await advance(rt, db, id, {
			state: "ready",
			preview: makeFakePreview(),
			total: 120,
		});
		const r = await review();
		expect(r.getByRole("textbox", { name: "Clave de Web" })).toHaveValue("WEB");
	});

	it("shows the reader's refusal in plain words, and starts over", async () => {
		const rt = installRealtime();
		const { user, db } = await open({
			imports: [makeFakeImport({ state: "uploaded", preview: null })],
		});
		await screen.findByRole("heading", { name: "Leyendo jira.csv…" });
		await advance(rt, db, "imp1", {
			state: "failed",
			error: {
				es: "Este archivo no parece una exportación CSV de Jira",
				en: "This file does not look like a Jira CSV export",
			},
			finishedAt: 2,
		});
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("No se pudo importar jira.csv");
		expect(alert).toHaveTextContent(
			"Este archivo no parece una exportación CSV de Jira",
		);
		await user.click(
			screen.getByRole("button", { name: "Probar con otro archivo" }),
		);
		expect(
			await screen.findByRole("radiogroup", { name: "¿De dónde viene?" }),
		).toBeInTheDocument();
	});

	it("is not offered while an import is running", async () => {
		await open({
			imports: [makeFakeImport({ state: "running", done: 3 })],
		});
		expect(
			await screen.findByRole("heading", { name: "Importando jira.csv" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Subir y revisar" }),
		).toBeNull();
	});

	it("shows why the server refused the upload", async () => {
		const { user, db } = await open({
			failures: {
				"POST /workspaces/w1/imports": {
					status: 409,
					code: "conflict",
					message:
						"Ya hay una importación en curso en este espacio; espera a que termine o cancélala",
				},
			},
		});
		await user.click(await screen.findByRole("radio", { name: /Linear/ }));
		await user.upload(screen.getByLabelText("Archivo"), csv("linear.csv"));
		await user.click(screen.getByRole("button", { name: "Subir y revisar" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Ya hay una importación en curso",
		);
		expect(db.imports).toHaveLength(0);
	});
});

describe("Jira in another language", () => {
	it("says how to export with English columns, in Spanish (the error's Spanish side)", async () => {
		const rt = installRealtime();
		const { db } = await open({
			imports: [makeFakeImport({ state: "uploaded", preview: null })],
		});
		await screen.findByRole("heading", { name: "Leyendo jira.csv…" });
		await advance(rt, db, "imp1", {
			state: "failed",
			error: JIRA_ENGLISH_COLUMNS,
			finishedAt: 2,
		});
		expect(await screen.findByRole("alert")).toHaveTextContent(
			JIRA_ENGLISH_COLUMNS.es,
		);
	});

	it("and in English for someone who reads English, from the earlier imports", async () => {
		const { user } = await open(
			{
				imports: [
					makeFakeImport({
						state: "failed",
						preview: null,
						error: JIRA_ENGLISH_COLUMNS,
						finishedAt: 2,
					}),
				],
				users: [{ ...ana, locale: "en" }, beto],
			},
			"en",
		);
		const earlier = await screen.findByRole("list", {
			name: "Earlier imports",
		});
		expect(within(earlier).getByText("Failed")).toBeInTheDocument();
		await user.click(
			within(earlier).getByRole("button", { name: "View jira.csv" }),
		);
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent(JIRA_ENGLISH_COLUMNS.en);
		expect(alert).not.toHaveTextContent("No reconocemos");
	});
});

describe("what the server wrote, in the language on screen", () => {
	const inEnglish = (over: Partial<FakeImportJob>) =>
		open(
			{
				imports: [makeFakeImport(over)],
				users: [{ ...ana, locale: "en" }, beto],
			},
			"en",
		);
	const warning = {
		es: "1 tarea tiene adjuntos: quedan como enlaces en la descripción.",
		en: "1 task has attachments: they stay as links in the description.",
	};

	it("the review's warnings: English on an English screen", async () => {
		await inEnglish({ preview: makeFakePreview({ warnings: [warning] }) });
		const region = within(
			await screen.findByRole("region", { name: "Review the import" }),
		);
		const list = region.getByRole("list", { name: "Warnings" });
		expect(within(list).getByRole("listitem")).toHaveTextContent(warning.en);
		expect(list).not.toHaveTextContent(warning.es);
	});

	it("the review's warnings: Spanish on a Spanish screen", async () => {
		await open({
			imports: [
				makeFakeImport({ preview: makeFakePreview({ warnings: [warning] }) }),
			],
		});
		const list = (await review()).getByRole("list", { name: "Avisos" });
		expect(within(list).getByRole("listitem")).toHaveTextContent(warning.es);
		expect(list).not.toHaveTextContent(warning.en);
	});

	it("why it failed: English on an English screen", async () => {
		const { user } = await inEnglish({
			id: "imp0",
			state: "failed",
			preview: null,
			finishedAt: 2,
			error: {
				es: "La importación se detuvo por un error inesperado",
				en: "The import stopped because of an unexpected error",
			},
		});
		await user.click(
			within(
				await screen.findByRole("list", { name: "Earlier imports" }),
			).getByRole("button", { name: "View jira.csv" }),
		);
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent(
			"The import stopped because of an unexpected error",
		);
		expect(alert).not.toHaveTextContent("inesperado");
	});

	it("why a task was skipped: English on an English screen", async () => {
		const rt = installRealtime();
		const { db } = await inEnglish({ state: "running", done: 1 });
		await screen.findByRole("progressbar");
		await advance(rt, db, "imp1", {
			state: "done",
			finishedAt: 5,
			result: {
				projects: [],
				created: 1,
				comments: 0,
				skipped: [
					{
						ref: "WEB-7",
						reason: {
							es: "Su padre está en otro proyecto",
							en: "Its parent is in another project",
						},
					},
				],
			},
		});
		const item = await screen.findByText(
			"WEB-7: Its parent is in another project",
		);
		expect(item).not.toHaveTextContent("Su padre");
	});
});

describe("the review", () => {
	const twoProjects = makeFakePreview({
		projects: [
			{ externalId: "10000", name: "Web", key: "WEB", taskCount: 120 },
			{ externalId: "10001", name: "App móvil", key: "APP", taskCount: 30 },
		],
		statuses: [
			...makeFakePreview().statuses,
			{
				projectExternalId: "10001",
				externalId: "Backlog",
				name: "Backlog",
				category: "unstarted",
			},
		],
		warnings: [
			{
				es: "3 títulos de más de 200 caracteres se recortarán",
				en: "3 titles over 200 characters will be cut",
			},
			{
				es: "El archivo trae 2 adjuntos: quedan como enlaces en la descripción",
				en: "The file brings 2 attachments: they stay as links in the description",
			},
		],
	});
	const ready = (preview = twoProjects) =>
		makeFakeImport({ preview, total: 150 });

	it("lists the projects, statuses, people and warnings the file brought", async () => {
		await open({ imports: [ready()] });
		const r = await review();
		expect(r.getByText(/jira\.csv · Jira · 150 tareas/)).toBeInTheDocument();
		const warnings = r.getByRole("list", { name: "Avisos" });
		expect(within(warnings).getAllByRole("listitem")).toHaveLength(2);
		expect(r.getByRole("checkbox", { name: "Importar Web" })).toBeChecked();
		expect(r.getByRole("textbox", { name: "Nombre de App móvil" })).toHaveValue(
			"App móvil",
		);
		expect(r.getByText("120 tareas")).toBeInTheDocument();
		expect(
			r.getByRole("combobox", { name: "Categoría de In Progress" }),
		).toHaveTextContent("En curso");
		// Proposed by the email: the member is Ana Pérez.
		expect(
			r.getByRole("combobox", { name: "Miembro para Ana García" }),
		).toHaveTextContent("Ana Pérez");
		expect(
			r.getByRole("combobox", { name: "Miembro para Zoe Park" }),
		).toHaveTextContent("Sin asignar");
	});

	it("checks each key as it is typed: format, repeated and already in use", async () => {
		const { user } = await open({ imports: [ready()] });
		const r = await review();
		const web = r.getByRole("textbox", { name: "Clave de Web" });
		await user.clear(web);
		await user.type(web, "1x");
		expect(web).toHaveAccessibleDescription(
			/Usa de 2 a 10 letras o números, empezando por una letra/,
		);
		expect(web).toHaveAttribute("aria-invalid", "true");

		await user.clear(web);
		await user.type(web, "app");
		expect(web).toHaveValue("APP");
		expect(web).toHaveAccessibleDescription(
			/Otro proyecto de esta importación ya usa esa clave/,
		);

		// PUL belongs to a project of the workspace.
		await user.clear(web);
		await user.type(web, "PUL");
		expect(web).toHaveAccessibleDescription(/Esa clave ya está en uso/);
		await user.click(r.getByRole("button", { name: "Usar PUL2" }));
		expect(web).toHaveValue("PUL2");
		expect(web).not.toHaveAttribute("aria-invalid");
		expect(r.getByRole("button", { name: "Importar" })).toBeEnabled();
	});

	it("starts with the choices made, then follows the progress", async () => {
		const { user, db } = await open({ imports: [ready()] });
		const r = await review();
		await user.click(r.getByRole("checkbox", { name: "Importar App móvil" }));
		// Its statuses leave the review with it.
		expect(
			r.queryByRole("combobox", { name: "Categoría de Backlog" }),
		).toBeNull();
		const name = r.getByRole("textbox", { name: "Nombre de Web" });
		await user.clear(name);
		await user.type(name, "Sitio web");
		await user.click(r.getByRole("combobox", { name: "Categoría de Done" }));
		await user.click(await screen.findByRole("option", { name: "Cancelado" }));
		await user.click(
			r.getByRole("combobox", { name: "Miembro para Zoe Park" }),
		);
		await user.click(await screen.findByRole("option", { name: "Beto Ruiz" }));
		await user.click(r.getByRole("button", { name: "Importar" }));

		expect(
			await screen.findByRole("progressbar", {
				name: "Progreso de la importación",
			}),
		).toHaveAttribute("aria-valuenow", "0");
		expect(calls(db, "POST", "/imports/imp1/start")[0]?.body).toEqual({
			projects: [{ externalId: "10000", key: "WEB", name: "Sitio web" }],
			statuses: [
				{
					projectExternalId: "10000",
					externalId: "To Do",
					category: "unstarted",
				},
				{
					projectExternalId: "10000",
					externalId: "In Progress",
					category: "started",
				},
				{
					projectExternalId: "10000",
					externalId: "Done",
					category: "canceled",
				},
			],
			people: [
				{ externalId: "acc-ana", memberId: "u1" },
				{ externalId: "acc-zoe", memberId: "u2" },
			],
		});
		expect(screen.getByText("0 de 120 tareas")).toBeInTheDocument();
	});

	it("offers only members who can take tasks", async () => {
		const guest = makeUser({
			id: "u3",
			name: "Gina Invitada",
			email: "g@x.com",
		});
		const off = makeUser({
			id: "u4",
			name: "Óscar Baja",
			email: "o@x.com",
			disabled: true,
		});
		const { user } = await open({
			users: [ana, beto, guest, off],
			members: {
				w1: [
					makeMember(ana, "admin"),
					makeMember(beto, "member"),
					makeMember(guest, "guest"),
					makeMember(off, "member"),
				],
			},
			imports: [ready()],
		});
		const r = await review();
		await user.click(
			r.getByRole("combobox", { name: "Miembro para Zoe Park" }),
		);
		const options = (await screen.findAllByRole("option")).map(
			(o) => o.textContent,
		);
		expect(options).toEqual(["Sin asignar", "Ana Pérez", "Beto Ruiz"]);
	});

	it("shows a key the server refused at its field, with the server's suggestion", async () => {
		const { user, db } = await open({
			imports: [ready()],
			// WEB was the old key of a project: only the server knows.
			oldKeys: { WEB: "p1" },
		});
		const r = await review();
		await user.click(r.getByRole("button", { name: "Importar" }));
		const web = r.getByRole("textbox", { name: "Clave de Web" });
		await waitFor(() =>
			expect(web).toHaveAccessibleDescription(/Esa clave ya está en uso/),
		);
		await user.click(r.getByRole("button", { name: "Usar WEB2" }));
		await user.click(r.getByRole("button", { name: "Importar" }));
		await screen.findByRole("progressbar", {
			name: "Progreso de la importación",
		});
		const last = calls(db, "POST", "/imports/imp1/start").at(-1)?.body as
			| { projects: { key: string }[] }
			| undefined;
		expect(last?.projects.map((p) => p.key)).toEqual(["WEB2", "APP"]);
	});

	it("needs one project at least", async () => {
		const { user, db } = await open({
			imports: [ready(makeFakePreview())],
		});
		const r = await review();
		await user.click(r.getByRole("checkbox", { name: "Importar Web" }));
		await user.click(r.getByRole("button", { name: "Importar" }));
		expect(
			await r.findByText("Elige al menos un proyecto."),
		).toBeInTheDocument();
		expect(calls(db, "POST", "/imports/imp1/start")).toHaveLength(0);
	});

	it("says archived Trello cards go to «Archivadas» as canceled, changeable there", async () => {
		const { user } = await open({
			imports: [
				makeFakeImport({
					source: "trello",
					fileName: "tablero.json",
					preview: makeFakePreview({
						projects: [
							{ externalId: "b1", name: "Tablero", key: "TAB", taskCount: 9 },
						],
						statuses: [
							{
								projectExternalId: "b1",
								externalId: "l1",
								name: "Pendiente",
								category: "unstarted",
							},
							{
								projectExternalId: "b1",
								externalId: TRELLO_ARCHIVED_STATUS,
								name: "Archivadas",
								category: "canceled",
							},
						],
						people: [],
					}),
				}),
			],
		});
		const r = await review();
		const archived = r.getByRole("combobox", {
			name: "Categoría de Archivadas",
		});
		expect(archived).toHaveTextContent("Cancelado");
		expect(archived).toHaveAccessibleDescription(
			/tarjetas archivadas de Trello van a «Archivadas», como canceladas/,
		);
		await user.click(archived);
		await user.click(await screen.findByRole("option", { name: "Hecho" }));
		expect(archived).toHaveTextContent("Hecho");
		expect(r.getByText("El archivo no nombra a nadie.")).toBeInTheDocument();
	});

	it("names the archived status as its row does, whatever the screen's language", async () => {
		await open({
			imports: [
				makeFakeImport({
					source: "trello",
					preview: makeFakePreview({
						statuses: [
							{
								projectExternalId: "p1",
								externalId: TRELLO_ARCHIVED_STATUS,
								name: "Archived",
								category: "canceled",
							},
						],
						projects: [
							{ externalId: "p1", name: "Board", key: "BRD", taskCount: 1 },
						],
						people: [],
					}),
				}),
			],
		});
		const r = await review();
		expect(
			r.getByRole("combobox", { name: "Categoría de Archived" }),
		).toHaveAccessibleDescription(/van a «Archived», como canceladas/);
	});

	it("discards the file only after confirming", async () => {
		const { user, db } = await open({ imports: [ready()] });
		const r = await review();
		const discard = r.getByRole("button", { name: "Descartar" });
		await user.click(discard);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Descartar este archivo?",
		});
		await user.click(within(dialog).getByRole("button", { name: "Volver" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(discard).toHaveFocus();
		expect(calls(db, "POST", "/imports/imp1/cancel")).toHaveLength(0);

		await user.click(discard);
		await user.click(
			within(
				await screen.findByRole("dialog", {
					name: "¿Descartar este archivo?",
				}),
			).getByRole("button", { name: "Descartar" }),
		);
		expect(
			await screen.findByRole("radiogroup", { name: "¿De dónde viene?" }),
		).toBeInTheDocument();
		expect(calls(db, "POST", "/imports/imp1/cancel")).toHaveLength(1);
	});
});

describe("importing and the summary", () => {
	const running = (over: Partial<FakeImportJob> = {}) =>
		makeFakeImport({
			state: "running",
			done: 60,
			result: {
				projects: [{ id: "p9", key: "WEB", name: "Web" }],
				created: 60,
				comments: 12,
				skipped: [],
			},
			...over,
		});

	it("coming back to the page shows the import in progress, live", async () => {
		const rt = installRealtime();
		const { db } = await open({ imports: [running()] });
		const bar = await screen.findByRole("progressbar", {
			name: "Progreso de la importación",
		});
		expect(bar).toHaveAttribute("aria-valuenow", "60");
		expect(bar).toHaveAttribute("aria-valuemax", "120");
		expect(screen.getByText("60 de 120 tareas")).toBeInTheDocument();
		await advance(rt, db, "imp1", { done: 90 });
		expect(await screen.findByText("90 de 120 tareas")).toBeInTheDocument();
	});

	it("cancels after confirming; what was imported stays", async () => {
		const { user, db } = await open({ imports: [running()] });
		const cancel = await screen.findByRole("button", {
			name: "Cancelar importación",
		});
		await user.click(cancel);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cancelar la importación?",
		});
		expect(dialog).toHaveTextContent(/Lo ya importado se queda/);
		await user.click(
			within(dialog).getByRole("button", { name: "Seguir importando" }),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(cancel).toHaveFocus();
		expect(calls(db, "POST", "/imports/imp1/cancel")).toHaveLength(0);

		await user.click(cancel);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Cancelar importación",
			}),
		);
		expect(
			await screen.findByRole("heading", { name: "Importación cancelada" }),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Web (WEB)" })).toHaveAttribute(
			"href",
			"/w/acme/p/WEB",
		);
		expect(calls(db, "POST", "/imports/imp1/cancel")).toHaveLength(1);
	});

	it("a failure midway links the projects already created, so trying again does not duplicate them unseen", async () => {
		const rt = installRealtime();
		const { db } = await open({ imports: [running()] });
		await screen.findByRole("progressbar");
		await advance(rt, db, "imp1", {
			state: "failed",
			error: {
				es: "La importación se detuvo por un error inesperado",
				en: "The import stopped because of an unexpected error",
			},
			finishedAt: 5,
			result: {
				projects: [{ id: "p9", key: "WEB", name: "Web" }],
				created: 200,
				comments: 0,
				skipped: [],
			},
		});
		const failed = within(
			await screen.findByRole("region", {
				name: "No se pudo importar jira.csv",
			}),
		);
		const list = failed.getByRole("list", {
			name: "Proyectos que se llegaron a crear",
		});
		expect(
			within(list).getByRole("link", { name: "Web (WEB)" }),
		).toHaveAttribute("href", "/w/acme/p/WEB");
		expect(
			failed.getByText(
				/Siguen en el espacio.*archivarlos.*crea proyectos nuevos/,
			),
		).toBeInTheDocument();
		expect(
			failed.getByRole("button", { name: "Probar con otro archivo" }),
		).toBeInTheDocument();
	});

	it("ends with what was created, a link to each project, and what was skipped", async () => {
		const rt = installRealtime();
		const { user, db } = await open({ imports: [running()] });
		await screen.findByRole("progressbar");
		await advance(rt, db, "imp1", {
			state: "done",
			done: 118,
			finishedAt: 5,
			result: {
				projects: [
					{ id: "p9", key: "WEB", name: "Web" },
					{ id: "p10", key: "APP", name: "App móvil" },
				],
				created: 118,
				comments: 40,
				skipped: [
					{
						ref: "WEB-7",
						reason: {
							es: "Su padre está en otro proyecto",
							en: "Its parent is in another project",
						},
					},
					{
						ref: null,
						reason: { es: "Una fila sin clave", en: "A row with no key" },
					},
				],
			},
		});
		const done = within(
			await screen.findByRole("region", { name: "Importación terminada" }),
		);
		expect(
			done.getByText("Se importaron 118 tareas y 40 comentarios."),
		).toBeInTheDocument();
		expect(done.getByRole("link", { name: "App móvil (APP)" })).toHaveAttribute(
			"href",
			"/w/acme/p/APP",
		);
		const skipped = done.getByRole("list", { name: "Omitidas (2)" });
		expect(within(skipped).getAllByRole("listitem")[0]).toHaveTextContent(
			"WEB-7: Su padre está en otro proyecto",
		);
		expect(within(skipped).getAllByRole("listitem")[1]).toHaveTextContent(
			"Una fila sin clave",
		);
		await user.click(
			done.getByRole("button", { name: "Importar otro archivo" }),
		);
		expect(
			await screen.findByRole("radiogroup", { name: "¿De dónde viene?" }),
		).toBeInTheDocument();
		// The summary stays reachable from the list of earlier imports.
		const earlier = await screen.findByRole("list", {
			name: "Importaciones anteriores",
		});
		expect(within(earlier).getByText("jira.csv")).toBeInTheDocument();
		expect(await within(earlier).findByText("Terminada")).toBeInTheDocument();
		await user.click(
			within(earlier).getByRole("button", { name: "Ver jira.csv" }),
		);
		expect(
			await screen.findByRole("region", { name: "Importación terminada" }),
		).toBeInTheDocument();
	});
});

describe("keyboard, accessibility and language", () => {
	it("works from the keyboard: source with the arrows, then the file and the button", async () => {
		const { user } = await open();
		const jira = await screen.findByRole("radio", { name: /Jira/ });
		jira.focus();
		await user.keyboard(" ");
		expect(jira).toBeChecked();
		await user.keyboard("{ArrowDown}");
		expect(screen.getByRole("radio", { name: /Linear/ })).toBeChecked();
		await user.tab();
		expect(screen.getByLabelText("Archivo")).toHaveFocus();
		await user.tab();
		expect(
			screen.getByRole("button", { name: "Subir y revisar" }),
		).toHaveFocus();
	});

	it("has no accessibility violations, in light and in dark", async () => {
		const both = async () => {
			await expectNoA11yViolations();
			document.documentElement.dataset.theme = "dark";
			try {
				await expectNoA11yViolations();
			} finally {
				delete document.documentElement.dataset.theme;
			}
		};
		const { user, view } = await open({
			imports: [
				makeFakeImport({
					preview: makeFakePreview({
						warnings: [{ es: "Un aviso", en: "A warning" }],
					}),
				}),
				makeFakeImport({
					id: "imp0",
					state: "done",
					createdAt: 1,
					finishedAt: 2,
					result: { projects: [], created: 3, comments: 0, skipped: [] },
				}),
			],
		});
		await review();
		await both();
		await user.click(screen.getByRole("button", { name: "Importar" }));
		await screen.findByRole("progressbar");
		await both();
		view.unmount();
		await open();
		await user.click(await screen.findByRole("radio", { name: /Trello/ }));
		await both();
	});

	it("speaks English", async () => {
		await open(
			{
				imports: [makeFakeImport()],
				users: [{ ...ana, locale: "en" }, beto],
			},
			"en",
		);
		const r = within(
			await screen.findByRole("region", { name: "Review the import" }),
		);
		expect(r.getByRole("textbox", { name: "Key of Web" })).toBeInTheDocument();
		expect(
			r.getByRole("combobox", { name: "Member for Zoe Park" }),
		).toHaveTextContent("Unassigned");
		expect(r.getByRole("button", { name: "Import" })).toBeInTheDocument();
	});
});

describe("the styles", () => {
	const read = () =>
		readFileSync(`${import.meta.dirname}/Integrations.module.css`, "utf8");

	it("fit 360 px: rows of the review wrap and the progress bar takes the width", () => {
		const css = read();
		expect(css).toMatch(/\.reviewRow\s*{[^}]*flex-wrap:\s*wrap/);
		expect(css).toMatch(/\.progressBar\s*{[^}]*width:\s*100%/);
		expect(css).not.toMatch(/min-width:\s*[3-9]\d\dpx/);
	});

	it("take every color from the theme tokens", () => {
		const css = read();
		expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(css).not.toMatch(/\brgba?\(/);
	});
});
