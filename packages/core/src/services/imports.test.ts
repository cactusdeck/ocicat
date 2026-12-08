import {
	IMPORT_JIRA_ENGLISH_REASON,
	ImportJobDTO,
	type ImportSource,
	JIRA_ENGLISH_COLUMNS,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { dialectOf } from "../db/dialect";
import { importJobs, projects, statuses, tasks, users } from "../db/schema";
import { readJira } from "../import/jira";
import {
	expectDefined,
	seedMembership,
	seedSetup,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { byteStream, importFixture, jiraCsv } from "../testing/importFixtures";
import { as, rejection } from "../testing/taskFixtures";
import {
	cancelImport,
	failImport,
	getImport,
	listImports,
	loadImportBundle,
	nextImportWork,
	purgeAbandonedImports,
	readImportFile,
	startImport,
	uploadImport,
} from "./imports";
import { importChunkSizes, runImportChunk } from "./importWriter";
import { purgeOrphanFiles } from "./maintenance";

const DAY = 24 * 60 * 60 * 1000;

/** A Jira CSV exported with its columns in Spanish (the profile language of whoever exported it). */
const JIRA_IN_SPANISH =
	"Resumen,Clave de incidencia,ID de la incidencia,Estado\nUno,ABC-1,1,Listo\n";

async function setup() {
	const ctx = await createTestCtx();
	const { user, workspace } = await seedSetup(ctx);
	const admin = as(user.id);
	const member = await seedUser(ctx, { name: "Bruno Díaz" });
	await seedMembership(ctx, { workspaceId: workspace.id, userId: member.id });
	const outsider = await seedUser(ctx, { name: "Fuera" });
	return { ctx, admin, adminId: user.id, ws: workspace, member, outsider };
}

function upload(
	ctx: TestCtx,
	actor: Actor,
	ws: string,
	source: ImportSource,
	text: string,
	fileName = "export.csv",
) {
	return uploadImport(ctx, actor, ws, { source, fileName }, byteStream(text));
}

/** Uploads and reads the file, as the runner does. */
async function ready(
	ctx: TestCtx,
	actor: Actor,
	ws: string,
	source: ImportSource,
	text: string,
) {
	const job = await upload(ctx, actor, ws, source, text);
	await readImportFile(ctx, job.id);
	return getImport(ctx, actor, job.id);
}

/** The admin's review as proposed: every project, status and person as the preview says. */
function asProposed(job: ImportJobDTO) {
	const preview = expectDefined(job.preview, "preview");
	return {
		projects: preview.projects.map((p) => ({
			externalId: p.externalId,
			key: p.key,
			name: p.name,
		})),
		statuses: preview.statuses.map((s) => ({
			projectExternalId: s.projectExternalId,
			externalId: s.externalId,
			category: s.category,
		})),
		people: preview.people.map((p) => ({
			externalId: p.externalId,
			memberId: p.memberId,
		})),
	};
}

/** Runs every piece, reading the file back for each one (as after a restart). */
async function runAll(ctx: TestCtx, id: string) {
	const bundle = await loadImportBundle(ctx, id);
	for (let i = 0; i < 1000; i++)
		if ((await runImportChunk(ctx, id, bundle)) === "done") return;
	throw new Error("the import never ended");
}

const fileCount = async (ctx: TestCtx) => {
	let n = 0;
	for await (const _ of ctx.files.list("")) n++;
	return n;
};

describe("uploading and reading an import", () => {
	it("an upload is `uploaded`; reading it makes it `ready` with the preview", async () => {
		const { ctx, admin, ws, member } = await setup();
		// Two members called "Ana Pérez": no proposal for her (the admin chooses).
		for (const _ of [1, 2]) {
			const ana = await seedUser(ctx, { name: "Ana Pérez" });
			await seedMembership(ctx, { workspaceId: ws.id, userId: ana.id });
		}
		const job = await upload(
			ctx,
			admin,
			ws.slug,
			"jira",
			importFixture("jira.csv"),
			"jira.csv",
		);
		ImportJobDTO.parse(job);
		expect(job).toMatchObject({
			source: "jira",
			state: "uploaded",
			fileName: "jira.csv",
			preview: null,
			result: null,
		});
		expect(await nextImportWork(ctx)).toEqual({ id: job.id, kind: "read" });
		const bundle = await readImportFile(ctx, job.id);
		expect(bundle?.projects).toHaveLength(2);
		const read = await getImport(ctx, admin, job.id);
		expect(read.state).toBe("ready");
		expect(read.total).toBe(6);
		const preview = expectDefined(read.preview);
		expect(preview.projects).toEqual([
			{ externalId: "ABC", name: "Acme Web", key: "ABC", taskCount: 5 },
			{ externalId: "OPS", name: "Operaciones", key: "OPS", taskCount: 1 },
		]);
		expect(preview.statuses).toContainEqual({
			projectExternalId: "ABC",
			externalId: "Won't Do",
			name: "Won't Do",
			category: "canceled",
		});
		// By name when the export carries no email, only if one member has it.
		expect(preview.people).toContainEqual({
			externalId: "557058:bbbb-2222",
			name: "Bruno Díaz",
			email: null,
			memberId: member.id,
		});
		expect(
			preview.people.find((p) => p.externalId === "557058:aaaa-1111")?.memberId,
		).toBeNull();
		expect(preview.warnings.map((w) => w.es)).toContain(
			"1 tarea tiene adjuntos: quedan como enlaces en la descripción.",
		);
		// Nothing is written before the admin starts it.
		expect(await ctx.db.select().from(projects)).toHaveLength(0);
		expect(await nextImportWork(ctx)).toBeNull();
	});

	it("people are proposed by email first, and never a guest or a disabled member", async () => {
		const { ctx, admin, ws } = await setup();
		const carla = await seedUser(ctx, {
			name: "Otra",
			email: "carla.ruiz@example.com",
		});
		await seedMembership(ctx, { workspaceId: ws.id, userId: carla.id });
		const guest = await seedUser(ctx, { name: "Gus Invitado" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: guest.id,
			role: "guest",
		});
		const gone = await seedUser(ctx, { name: "Dora Baja", disabledAt: 1 });
		await seedMembership(ctx, { workspaceId: ws.id, userId: gone.id });
		const csv = [
			"ID,Team,Title,Status,Assignee,Created",
			"ENG-1,Ingeniería,Una,Todo,carla.ruiz@example.com,2024-01-01T00:00:00.000Z",
			"ENG-2,Ingeniería,Dos,Todo,Gus Invitado,2024-01-01T00:00:00.000Z",
			"ENG-3,Ingeniería,Tres,Todo,Dora Baja,2024-01-01T00:00:00.000Z",
		].join("\n");
		const job = await ready(ctx, admin, ws.id, "linear", csv);
		const people = expectDefined(job.preview).people;
		expect(
			people.find((p) => p.name === "carla.ruiz@example.com")?.memberId,
		).toBe(carla.id);
		expect(people.find((p) => p.name === "Gus Invitado")?.memberId).toBeNull();
		expect(people.find((p) => p.name === "Dora Baja")?.memberId).toBeNull();
	});

	it("a proposed key already used in the workspace is replaced by a free one", async () => {
		const { ctx, admin, ws } = await setup();
		const first = await ready(ctx, admin, ws.id, "jira", jiraCsv({ tasks: 2 }));
		await startImport(ctx, admin, first.id, asProposed(first));
		await runAll(ctx, first.id);
		const second = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			jiraCsv({ tasks: 2 }),
		);
		expect(expectDefined(second.preview).projects[0]?.key).toBe("GEN2");
	});

	it("a file that is not from the source fails with the reader's message and creates nothing", async () => {
		const { ctx, admin, ws } = await setup();
		const job = await upload(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("trello.json"),
		);
		expect(await readImportFile(ctx, job.id)).toBeNull();
		const failed = await getImport(ctx, admin, job.id);
		expect(failed.state).toBe("failed");
		expect(failed.error?.es).toBe(
			"Este archivo no parece una exportación de Jira",
		);
		expect(failed.finishedAt).toBe(ctx.now());
		expect(await ctx.db.select().from(projects)).toHaveLength(0);
		expect(await fileCount(ctx)).toBe(0);
		// A failed import is not active: another one may follow.
		await upload(ctx, admin, ws.id, "trello", importFixture("trello.json"));
	});

	it("a Jira CSV with translated columns fails with the advice to export in English, word for word", async () => {
		const { ctx, admin, ws } = await setup();
		const job = await upload(ctx, admin, ws.id, "jira", JIRA_IN_SPANISH);
		expect(await readImportFile(ctx, job.id)).toBeNull();
		const failed = await getImport(ctx, admin, job.id);
		expect(failed.state).toBe("failed");
		expect(failed.error?.es).toBe(JIRA_ENGLISH_COLUMNS.es);
		expect(await ctx.db.select().from(projects)).toHaveLength(0);
	});

	it("a Jira CSV with Spanish columns fails in both languages, with the reason that says so", async () => {
		const { ctx, admin, ws } = await setup();
		const csv = JIRA_IN_SPANISH;
		const thrown = await rejection(
			readJira(
				(async function* () {
					yield csv;
				})(),
			),
		);
		expect(thrown?.details).toMatchObject({
			reason: IMPORT_JIRA_ENGLISH_REASON,
		});
		const job = await upload(ctx, admin, ws.id, "jira", csv);
		expect(await readImportFile(ctx, job.id)).toBeNull();
		const failed = await getImport(ctx, admin, job.id);
		expect(failed.state).toBe("failed");
		expect(failed.error).toEqual(JIRA_ENGLISH_COLUMNS);
	});

	it("with a brand that renames the app, Jira's advice names it in both languages", async () => {
		const { ctx, admin, ws } = await setup();
		ctx.hooks.brand = { appName: "Acme" };
		const job = await upload(ctx, admin, ws.id, "jira", JIRA_IN_SPANISH);
		await readImportFile(ctx, job.id);
		const error = expectDefined((await getImport(ctx, admin, job.id)).error);
		expect(error).toEqual({
			es: JIRA_ENGLISH_COLUMNS.es.replace("Pulso", "Acme"),
			en: JIRA_ENGLISH_COLUMNS.en.replace("Pulso", "Acme"),
		});
		expect(`${error.es} ${error.en}`).not.toContain("Pulso");
	});

	it("an error, warnings and skipped reasons stored as plain text (an older database) read as both languages", async () => {
		const { ctx, admin, ws } = await setup();
		const job = await ready(ctx, admin, ws.id, "jira", jiraCsv({ tasks: 2 }));
		const preview = expectDefined(job.preview);
		await ctx.db
			.update(importJobs)
			.set({
				state: "failed",
				error: "broken file",
				preview: JSON.stringify({ ...preview, warnings: ["a warning"] }),
				result: JSON.stringify({
					projects: [],
					created: 0,
					comments: 0,
					skipped: [{ ref: "ABC-1", reason: "no parent" }],
				}),
			})
			.where(eq(importJobs.id, job.id));
		const old = await getImport(ctx, admin, job.id);
		expect(old.error).toEqual({ es: "broken file", en: "broken file" });
		expect(old.preview?.warnings).toEqual([
			{ es: "a warning", en: "a warning" },
		]);
		expect(old.result?.skipped).toEqual([
			{ ref: "ABC-1", reason: { es: "no parent", en: "no parent" } },
		]);
		expect(ImportJobDTO.safeParse(old).success).toBe(true);
	});

	it("the review warns in both languages, with numbers grouped per language", async () => {
		const { ctx, admin, ws } = await setup();
		const job = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		expect(expectDefined(job.preview).warnings).toContainEqual({
			es: "1 tarea tiene adjuntos: quedan como enlaces en la descripción.",
			en: "1 task has attachments: they stay as links in the description.",
		});
	});

	it("what the import writes in the file is in the language of who uploaded it", async () => {
		const { ctx, admin, adminId, ws } = await setup();
		await ctx.db
			.update(users)
			.set({ locale: "en" })
			.where(eq(users.id, adminId));
		const csv = [
			"Summary,Issue key,Issue id,Issue Type,Status",
			"Uno,ABC-1,1,Task,",
		].join("\n");
		const job = await ready(ctx, admin, ws.id, "jira", csv);
		expect(expectDefined(job.preview).statuses).toContainEqual(
			expect.objectContaining({ name: "(no status)" }),
		);
	});

	it("a new upload cancels an upload or a review of the same workspace that was never started", async () => {
		const { ctx, admin, ws } = await setup();
		const old = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		const newer = await upload(
			ctx,
			admin,
			ws.id,
			"linear",
			importFixture("linear.csv"),
		);
		expect((await getImport(ctx, admin, old.id)).state).toBe("cancelled");
		expect((await getImport(ctx, admin, newer.id)).state).toBe("uploaded");
		expect(await fileCount(ctx)).toBe(1);
		expect((await listImports(ctx, admin, ws.id)).map((j) => j.id)).toEqual([
			newer.id,
			old.id,
		]);
	});

	it("only a workspace admin with a session imports; members are refused, outsiders see nothing", async () => {
		const { ctx, admin, adminId, ws, member, outsider } = await setup();
		const job = await upload(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		const token: Actor = {
			kind: "user",
			userId: adminId,
			via: "api",
			token: {
				id: "t1",
				workspaceId: ws.id,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		const text = importFixture("jira.csv");
		for (const [who, code] of [
			[token, "forbidden"],
			[as(member.id), "forbidden"],
			[as(outsider.id), "not_found"],
		] as const) {
			expect(
				(await rejection(upload(ctx, who, ws.id, "jira", text)))?.code,
			).toBe(code);
			expect((await rejection(getImport(ctx, who, job.id)))?.code).toBe(code);
			expect((await rejection(listImports(ctx, who, ws.id)))?.code).toBe(code);
			expect((await rejection(cancelImport(ctx, who, job.id)))?.code).toBe(
				code,
			);
		}
		expect((await rejection(getImport(ctx, admin, "nope")))?.code).toBe(
			"not_found",
		);
		// An unknown source is refused before anything is stored.
		const bad = await rejection(
			uploadImport(
				ctx,
				admin,
				ws.id,
				{ source: "asana", fileName: "x" },
				byteStream("x"),
			),
		);
		expect(bad).toMatchObject({
			code: "validation",
			details: { field: "source" },
		});
		expect(await fileCount(ctx)).toBe(1);
	});
});

describe("starting an import", () => {
	it("creates the projects with the chosen keys and the statuses with the chosen categories", async () => {
		const { ctx, admin, ws } = await setup();
		const job = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		const input = asProposed(job);
		input.projects = input.projects.map((p) =>
			p.externalId === "ABC" ? { ...p, key: "WEB", name: "Web de Acme" } : p,
		);
		// "Backlog" goes to started and OPS's only status to done.
		input.statuses = input.statuses.map((s) =>
			s.externalId === "Backlog"
				? { ...s, category: "started" }
				: s.projectExternalId === "OPS"
					? { ...s, category: "done" }
					: s,
		);
		const started = await startImport(ctx, admin, job.id, input);
		expect(started.state).toBe("queued");
		expect(started.result?.projects.map((p) => [p.key, p.name])).toEqual([
			["WEB", "Web de Acme"],
			["OPS", "Operaciones"],
		]);
		expect(await nextImportWork(ctx)).toEqual({ id: job.id, kind: "write" });
		const [web, ops] = await Promise.all(
			["WEB", "OPS"].map(async (key) =>
				expectDefined(
					(
						await ctx.db.select().from(projects).where(eq(projects.key, key))
					)[0],
					key,
				),
			),
		);
		expect(web?.visibility).toBe("workspace");
		const columns = async (projectId: string) =>
			(
				await ctx.db
					.select()
					.from(statuses)
					.where(eq(statuses.projectId, projectId))
			)
				.sort((a, b) => (a.position < b.position ? -1 : 1))
				.map((s) => [s.name, s.category]);
		expect(await columns(expectDefined(web).id)).toEqual([
			["To Do", "unstarted"],
			["Backlog", "started"],
			["In Progress", "started"],
			["Done", "done"],
			["Won't Do", "canceled"],
		]);
		// Every category keeps at least one status: the missing ones get Pulso's.
		expect(await columns(expectDefined(ops).id)).toEqual([
			["Por hacer", "unstarted"],
			["En curso", "started"],
			["Esperando proveedor", "done"],
			["Cancelado", "canceled"],
		]);
	});

	it("a project left out is not imported", async () => {
		const { ctx, admin, ws } = await setup();
		const job = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		const input = asProposed(job);
		input.projects = input.projects.filter((p) => p.externalId === "OPS");
		const started = await startImport(ctx, admin, job.id, input);
		expect(started.total).toBe(1);
		await runAll(ctx, job.id);
		expect((await ctx.db.select().from(projects)).map((p) => p.key)).toEqual([
			"OPS",
		]);
		expect(await ctx.db.select().from(tasks)).toHaveLength(1);
	});

	it("a key already used is a conflict with a suggestion; the same key twice is a validation error", async () => {
		const { ctx, admin, ws } = await setup();
		const first = await ready(ctx, admin, ws.id, "jira", jiraCsv({ tasks: 1 }));
		await startImport(ctx, admin, first.id, asProposed(first));
		await runAll(ctx, first.id);
		const job = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		const input = asProposed(job);
		const taken = await rejection(
			startImport(ctx, admin, job.id, {
				...input,
				projects: input.projects.map((p) =>
					p.externalId === "ABC" ? { ...p, key: "GEN" } : p,
				),
			}),
		);
		expect(taken).toMatchObject({
			code: "conflict",
			details: { field: "key", suggestion: "GEN2" },
		});
		const twice = await rejection(
			startImport(ctx, admin, job.id, {
				...input,
				projects: input.projects.map((p) => ({ ...p, key: "DUP" })),
			}),
		);
		expect(twice).toMatchObject({
			code: "validation",
			details: { field: "key" },
		});
		// Nothing was created by the refused starts, and the review is still there.
		expect((await ctx.db.select().from(projects)).map((p) => p.key)).toEqual([
			"GEN",
		]);
		expect((await getImport(ctx, admin, job.id)).state).toBe("ready");
	});

	it("unknown projects, people who cannot be assigned and a review already started are refused", async () => {
		const { ctx, admin, ws, outsider } = await setup();
		const job = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		const input = asProposed(job);
		expect(
			await rejection(
				startImport(ctx, admin, job.id, {
					...input,
					projects: [{ externalId: "ZZZ", key: "ZZZ", name: "Z" }],
				}),
			),
		).toMatchObject({ code: "validation", details: { field: "projects" } });
		expect(
			await rejection(
				startImport(ctx, admin, job.id, {
					...input,
					people: [{ externalId: "557058:aaaa-1111", memberId: outsider.id }],
				}),
			),
		).toMatchObject({ code: "validation", details: { field: "people" } });
		await startImport(ctx, admin, job.id, input);
		expect(
			(await rejection(startImport(ctx, admin, job.id, input)))?.code,
		).toBe("conflict");
	});

	it("one active import per workspace: a second upload or start is a conflict", async () => {
		const { ctx, admin, adminId, ws } = await setup();
		const job = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		await startImport(ctx, admin, job.id, asProposed(job));
		const second = await rejection(
			upload(ctx, admin, ws.id, "linear", importFixture("linear.csv")),
		);
		expect(second).toMatchObject({ code: "conflict" });
		expect(await fileCount(ctx)).toBe(1);
		// Another workspace is not held up.
		const other = await seedWorkspace(ctx);
		await seedMembership(ctx, {
			workspaceId: other.id,
			userId: adminId,
			role: "admin",
		});
		await upload(ctx, admin, other.id, "linear", importFixture("linear.csv"));
	});
});

describe("cancelling and housekeeping", () => {
	it("cancelling between pieces keeps what was written and drops the file", async () => {
		const { ctx, admin, ws } = await setup();
		const job = await ready(ctx, admin, ws.id, "jira", jiraCsv({ tasks: 450 }));
		await startImport(ctx, admin, job.id, asProposed(job));
		const bundle = await loadImportBundle(ctx, job.id);
		// One piece: 200 tasks (50 on PostgreSQL).
		const piece = importChunkSizes(dialectOf(ctx.db)).tasks;
		expect(await runImportChunk(ctx, job.id, bundle)).toBe("more");
		const cancelled = await cancelImport(ctx, admin, job.id);
		expect(cancelled.state).toBe("cancelled");
		expect(cancelled.done).toBe(piece);
		expect(cancelled.finishedAt).toBe(ctx.now());
		expect(await ctx.db.select().from(tasks)).toHaveLength(piece);
		expect(await fileCount(ctx)).toBe(0);
		// The next piece finds it cancelled and writes nothing.
		expect(await runImportChunk(ctx, job.id, bundle)).toBe("done");
		expect(await ctx.db.select().from(tasks)).toHaveLength(piece);
		expect(await nextImportWork(ctx)).toBeNull();
		expect((await rejection(cancelImport(ctx, admin, job.id)))?.code).toBe(
			"conflict",
		);
		// Not active any more: a new import may start.
		await upload(ctx, admin, ws.id, "jira", jiraCsv({ tasks: 1 }));
	});

	it("the orphan sweep leaves an import's file alone; finishing deletes it", async () => {
		const { ctx, admin, ws } = await setup();
		const job = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		ctx.advance(2 * DAY);
		expect(await purgeOrphanFiles(ctx)).toBe(0);
		expect(await fileCount(ctx)).toBe(1);
		await startImport(ctx, admin, job.id, asProposed(job));
		await runAll(ctx, job.id);
		expect((await getImport(ctx, admin, job.id)).state).toBe("done");
		expect(await fileCount(ctx)).toBe(0);
		const [row] = await ctx.db
			.select()
			.from(importJobs)
			.where(eq(importJobs.id, job.id));
		expect(row?.storageKey).toBeNull();
	});

	it("an upload or review left for more than a day goes, with its file; started imports stay", async () => {
		const { ctx, admin, ws } = await setup();
		const started = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			jiraCsv({ tasks: 450 }),
		);
		await startImport(ctx, admin, started.id, asProposed(started));
		await runAll(ctx, started.id);
		const left = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		ctx.advance(DAY - 1);
		expect(await purgeAbandonedImports(ctx)).toBe(0);
		ctx.advance(2);
		expect(await purgeAbandonedImports(ctx)).toBe(1);
		expect((await rejection(getImport(ctx, admin, left.id)))?.code).toBe(
			"not_found",
		);
		expect((await getImport(ctx, admin, started.id)).state).toBe("done");
		expect(await fileCount(ctx)).toBe(0);
	});

	it("a running import whose file is gone fails with a clear message", async () => {
		const { ctx, admin, ws } = await setup();
		const job = await ready(
			ctx,
			admin,
			ws.id,
			"jira",
			importFixture("jira.csv"),
		);
		await startImport(ctx, admin, job.id, asProposed(job));
		const [row] = await ctx.db
			.select()
			.from(importJobs)
			.where(eq(importJobs.id, job.id));
		await ctx.files.delete(expectDefined(row?.storageKey));
		const lost = await rejection(loadImportBundle(ctx, job.id));
		expect(lost?.text?.es).toBe(
			"No encontramos el archivo de esta importación",
		);
		await failImport(ctx, job.id, lost?.text ?? { es: "", en: "" });
		const failed = await getImport(ctx, admin, job.id);
		expect(failed).toMatchObject({
			state: "failed",
			error: lost?.text,
			finishedAt: ctx.now(),
		});
		expect(await nextImportWork(ctx)).toBeNull();
	});
});
