import {
	CSV_COLUMNS,
	CSV_COLUMNS_EN,
	type ExportTask,
	PulsoExport,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	attachments,
	memberships,
	projectMembers,
	projects,
	taskLinks,
	tasks,
	users,
} from "../db/schema";
import { parseCsv } from "../import/csv";
import {
	expectDefined,
	seedMembership,
	seedSetup,
	seedTeam,
	seedUser,
} from "../testing/fixtures";
import { createTestCtx, TEST_EPOCH } from "../testing/harness";
import { as, rejection } from "../testing/taskFixtures";
import { addAttachment } from "./attachments";
import { createComment } from "./comments";
import { createCustomField } from "./customFields";
import { createCycle } from "./cycles";
import {
	EXPORT_PAGE,
	EXPORT_RECHECK_PAGES,
	exportProjectJson,
	exportTasksCsv,
	exportWorkspaceJson,
} from "./exports";
import { createLabel } from "./labels";
import { createMilestone } from "./milestones";
import { createProject, setProjectArchived, updateProject } from "./projects";
import { addRelation } from "./relations";
import { createTask, deleteTask } from "./tasks";
import { createTemplate } from "./templates";

const collect = async (chunks: AsyncIterable<string>): Promise<string> => {
	let out = "";
	for await (const c of chunks) out += c;
	return out;
};

async function* once(text: string): AsyncIterable<string> {
	yield text;
}

const rows = async (text: string): Promise<string[][]> => {
	const out: string[][] = [];
	for await (const r of parseCsv(once(text), { delimiter: "," })) out.push(r);
	return out;
};

const HYPERLINK = '=HYPERLINK("http://evil.example","x")';

/**
 * Ana (admin, es), Bob (member, es), Gus (guest on WEB, en), a team; projects
 * WEB (open), SEC (restricted, only Ana) and OLD (archived); a task with
 * everything on it, a sub-task, a task in the trash, two milestones (WEB uses
 * one), a relation to the secret task, a comment, an attachment and a link.
 */
async function world() {
	const ctx = await createTestCtx();
	const setup = await seedSetup(ctx, { locale: "es" });
	const ws = setup.workspace;
	const ana = as(setup.user.id);
	const bobRow = await seedUser(ctx, {
		name: "Bob",
		email: "bob@team.com",
		locale: "es",
	});
	await seedMembership(ctx, { workspaceId: ws.id, userId: bobRow.id });
	const gusRow = await seedUser(ctx, {
		name: "Gus",
		email: "gus@outside.com",
		locale: "en",
	});
	await seedMembership(ctx, {
		workspaceId: ws.id,
		userId: gusRow.id,
		role: "guest",
	});
	const team = await seedTeam(ctx, {
		workspaceId: ws.id,
		name: "Core",
		memberIds: [bobRow.id],
	});
	const web = await createProject(ctx, ana, ws.id, { name: "Web", key: "WEB" });
	await ctx.db
		.insert(projectMembers)
		.values({ projectId: web.id, userId: gusRow.id, createdAt: TEST_EPOCH });
	await updateProject(ctx, ana, web.id, { cyclesEnabled: true });
	const sec = await createProject(ctx, ana, ws.id, {
		name: "Secret",
		key: "SEC",
		visibility: "restricted",
	});
	const old = await createProject(ctx, ana, ws.id, {
		name: "Vintage",
		key: "OLD",
	});
	const label = await createLabel(ctx, ana, ws.id, {
		name: "frontend",
		color: "blue",
	});
	const launch = await createMilestone(ctx, ana, ws.id, {
		name: "Launch",
		targetDate: "2026-12-01",
	});
	const other = await createMilestone(ctx, ana, ws.id, {
		name: "Other milestone",
	});
	const field = await createCustomField(ctx, ana, web.id, {
		name: "Client",
		kind: "text",
	});
	const cycle = await createCycle(
		ctx,
		ana,
		web.id,
		{},
		{ today: "2026-11-19" },
	);
	await createTemplate(ctx, ana, web.id, {
		name: "Bug",
		body: {
			type: "bug",
			title: "Failure",
			description: "",
			priority: "high",
			labelIds: [label.id],
			assigneeIds: [bobRow.id],
			estimate: null,
			fields: {},
			subtasks: [],
		},
	});
	const epic = await createTask(ctx, ana, {
		projectId: web.id,
		title: "Big epic",
		type: "epic",
	});
	const full = await createTask(ctx, ana, {
		projectId: web.id,
		title: HYPERLINK,
		description: "A **long** description",
		priority: "high",
		assigneeIds: [bobRow.id],
		primaryAssigneeId: bobRow.id,
		labelIds: [label.id],
		estimate: 3,
		startDate: "2026-11-20",
		dueDate: "2026-11-30",
		epicId: epic.id,
		cycleId: cycle.id,
		milestoneId: launch.id,
		fields: { [field.id]: "ACME, S.A." },
	});
	const sub = await createTask(ctx, ana, {
		projectId: web.id,
		title: 'With "quotes"\nand a break',
		parentId: full.id,
	});
	const secret = await createTask(ctx, ana, {
		projectId: sec.id,
		title: "Classified",
	});
	const gone = await createTask(ctx, ana, {
		projectId: web.id,
		title: "Trashed",
	});
	await deleteTask(ctx, ana, gone.id);
	await createTask(ctx, ana, { projectId: old.id, title: "Antigua" });
	await setProjectArchived(ctx, ana, old.id, true);
	await addRelation(ctx, ana, full.id, { type: "blocks", taskId: sub.id });
	await addRelation(ctx, ana, full.id, { type: "relates", taskId: secret.id });
	await createComment(ctx, as(bobRow.id), full.id, { body: "My comment" });
	const file = await addAttachment(
		ctx,
		ana,
		full.id,
		{ name: "note.txt", contentType: "text/plain" },
		new TextEncoder().encode("word"),
	);
	await ctx.db.insert(taskLinks).values({
		id: "link-1",
		taskId: full.id,
		provider: "github",
		kind: "pr",
		externalId: "acme/web#12",
		repo: "acme/web",
		number: 12,
		sha: null,
		title: "Fix the login screen",
		state: "open",
		author: "octo",
		url: "https://github.com/acme/web/pull/12",
		createdAt: TEST_EPOCH,
		updatedAt: TEST_EPOCH,
	});
	const token: Actor = {
		kind: "user",
		userId: setup.user.id,
		via: "api",
		token: {
			id: "tok",
			workspaceId: ws.id,
			scope: "read",
			projectIds: null,
			clientName: null,
		},
	};
	return {
		ctx,
		ws,
		ana,
		anaId: setup.user.id,
		bob: as(bobRow.id),
		bobId: bobRow.id,
		gus: as(gusRow.id),
		token,
		team,
		web,
		sec,
		old,
		label,
		launch,
		other,
		field,
		cycle,
		epic,
		full,
		sub,
		secret,
		gone,
		file,
	};
}

const taskOf = (doc: PulsoExport, ref: string): ExportTask =>
	expectDefined(
		doc.tasks.find((t) => t.ref === ref),
		ref,
	);

describe("exportWorkspaceJson", () => {
	it("an admin gets the whole workspace as ocicat-export v1", async () => {
		const w = await world();
		const text = await collect(exportWorkspaceJson(w.ctx, w.ana, w.ws.slug));
		const doc = PulsoExport.parse(JSON.parse(text));
		expect(doc).toMatchObject({
			format: "ocicat-export",
			version: 1,
			scope: "workspace",
			workspace: { id: w.ws.id, slug: w.ws.slug, name: w.ws.name },
		});
		expect(doc.members?.map((m) => [m.name, m.email, m.role])).toEqual([
			["Ana", "ana@team.com", "admin"],
			["Bob", "bob@team.com", "member"],
			["Gus", "gus@outside.com", "guest"],
		]);
		expect(doc.teams).toEqual([
			{ id: w.team.id, name: "Core", memberIds: [w.bobId] },
		]);
		expect(doc.labels).toEqual([
			{ id: w.label.id, name: "frontend", color: "blue" },
		]);
		expect(doc.milestones?.map((m) => m.name).sort()).toEqual([
			"Launch",
			"Other milestone",
		]);
		// Archived projects too, with the date; every project with its settings.
		expect(doc.projects.map((p) => [p.key, p.archivedAt !== null])).toEqual([
			["SEC", false],
			["OLD", true],
			["WEB", false],
		]);
		const web = expectDefined(doc.projects.find((p) => p.key === "WEB"));
		expect(web.statuses.map((s) => s.category)).toContain("started");
		expect(web.fields.map((f) => f.name)).toEqual(["Client"]);
		expect(web.templates.map((t) => t.name)).toEqual(["Bug"]);
		expect(web.cycles.map((c) => c.id)).toEqual([w.cycle.id]);
		expect(web.cyclesEnabled).toBe(true);
		// Deleted tasks never; archived and restricted projects' tasks yes.
		expect(doc.tasks.map((t) => t.ref)).toEqual([
			"SEC-1",
			"OLD-1",
			"WEB-1",
			"WEB-2",
			"WEB-3",
		]);
		expect(text).not.toContain("Trashed");

		const full = taskOf(doc, "WEB-2");
		expect(full).toMatchObject({
			id: w.full.id,
			title: HYPERLINK,
			description: "A **long** description",
			url: `https://pulso.test/w/${w.ws.slug}/t/WEB-2`,
			priority: "high",
			estimate: 3,
			startDate: "2026-11-20",
			dueDate: "2026-11-30",
			epicId: w.epic.id,
			cycleId: w.cycle.id,
			milestoneId: w.launch.id,
			primaryAssigneeId: w.bobId,
			assigneeIds: [w.bobId],
			labelIds: [w.label.id],
			fields: { [w.field.id]: "ACME, S.A." },
			createdBy: w.anaId,
		});
		expect(
			full.relations.map((r) => [r.type, r.direction, r.ref]).sort(),
		).toEqual([
			["blocks", "outgoing", "WEB-3"],
			["relates", "outgoing", "SEC-1"],
		]);
		expect(full.links).toMatchObject([
			{
				repo: "acme/web",
				number: 12,
				state: "open",
				title: "Fix the login screen",
			},
		]);
		expect(full.comments).toMatchObject([
			{ authorId: w.bobId, body: "My comment" },
		]);
		expect(full.attachments).toEqual([
			{
				id: w.file.id,
				name: "note.txt",
				contentType: "text/plain",
				size: 4,
				uploadedBy: w.anaId,
				createdAt: w.file.createdAt,
				url: `https://pulso.test/api/v1/attachments/${w.file.id}/content`,
			},
		]);
		const sub = taskOf(doc, "WEB-3");
		expect(sub.parentId).toBe(w.full.id);
		expect(sub.relations.map((r) => [r.direction, r.ref])).toEqual([
			["incoming", "WEB-2"],
		]);
		expect(doc.people.map((p) => p.name).sort()).toEqual(["Ana", "Bob"]);
		expect(doc.people.every((p) => !("email" in p))).toBe(true);
	});

	it("carries no secret, hash or storage key", async () => {
		const w = await world();
		const text = await collect(exportWorkspaceJson(w.ctx, w.ana, w.ws.id));
		const [ana] = await w.ctx.db
			.select({ hash: users.passwordHash })
			.from(users)
			.where(eq(users.id, w.anaId));
		const [file] = await w.ctx.db
			.select({ key: attachments.storageKey })
			.from(attachments);
		expect(expectDefined(ana?.hash)).not.toBe("");
		expect(text).not.toContain(expectDefined(ana?.hash));
		expect(text).not.toContain(expectDefined(file?.key));
		for (const word of ["passwordHash", "password", "tokenHash", "secret"])
			expect(text).not.toContain(`"${word}"`);
	});

	it("only an admin of the workspace, and never with a token", async () => {
		const w = await world();
		expect(
			(await rejection(collect(exportWorkspaceJson(w.ctx, w.bob, w.ws.id))))
				?.code,
		).toBe("forbidden");
		expect(
			(await rejection(collect(exportWorkspaceJson(w.ctx, w.gus, w.ws.id))))
				?.code,
		).toBe("forbidden");
		expect(
			(await rejection(collect(exportWorkspaceJson(w.ctx, w.token, w.ws.id))))
				?.code,
		).toBe("forbidden");
		const stranger = await seedUser(w.ctx, { name: "Sam" });
		expect(
			(
				await rejection(
					collect(exportWorkspaceJson(w.ctx, as(stranger.id), w.ws.id)),
				)
			)?.code,
		).toBe("not_found");
	});
});

describe("exportProjectJson", () => {
	it("a member gets the project: no e-mails, only the milestones its tasks use, only relations they read", async () => {
		const w = await world();
		const text = await collect(exportProjectJson(w.ctx, w.bob, w.web.id));
		const doc = PulsoExport.parse(JSON.parse(text));
		expect(doc.scope).toBe("project");
		expect(doc.members).toBeUndefined();
		expect(doc.teams).toBeUndefined();
		expect(text).not.toContain("@team.com");
		expect(text).not.toContain("@outside.com");
		expect(doc.projects.map((p) => p.key)).toEqual(["WEB"]);
		expect(doc.milestones?.map((m) => m.id)).toEqual([w.launch.id]);
		expect(doc.tasks.map((t) => t.ref)).toEqual(["WEB-1", "WEB-2", "WEB-3"]);
		// SEC-1 is restricted: Bob does not read it, so neither the relation nor its title.
		expect(taskOf(doc, "WEB-2").relations.map((r) => r.ref)).toEqual(["WEB-3"]);
		expect(text).not.toContain("Classified");
		expect(text).not.toContain("SEC-1");
		expect(doc.people.map((p) => p.name).sort()).toEqual(["Ana", "Bob"]);
	});

	it("a guest gets no milestones at all and no e-mails", async () => {
		const w = await world();
		const text = await collect(exportProjectJson(w.ctx, w.gus, w.web.id));
		const doc = PulsoExport.parse(JSON.parse(text));
		expect("milestones" in doc).toBe(false);
		expect(doc.tasks.every((t) => !("milestoneId" in t))).toBe(true);
		expect(text).not.toContain("Launch");
		expect(text).not.toContain(w.launch.id);
		expect(text).not.toContain("@team.com");
	});

	it("an archived project still exports", async () => {
		const w = await world();
		const doc = PulsoExport.parse(
			JSON.parse(await collect(exportProjectJson(w.ctx, w.bob, w.old.id))),
		);
		expect(doc.tasks.map((t) => t.ref)).toEqual(["OLD-1"]);
		expect(doc.projects[0]?.archivedAt).not.toBeNull();
	});

	it("a project the person cannot read is the same not_found as one that does not exist; a token is forbidden", async () => {
		const w = await world();
		const hidden = await rejection(
			collect(exportProjectJson(w.ctx, w.bob, w.sec.id)),
		);
		const missing = await rejection(
			collect(exportProjectJson(w.ctx, w.bob, "nope")),
		);
		expect(hidden?.code).toBe("not_found");
		expect(hidden).toEqual(missing);
		expect(
			(await rejection(collect(exportProjectJson(w.ctx, w.token, w.web.id))))
				?.code,
		).toBe("forbidden");
	});
});

describe("exportTasksCsv", () => {
	const header = (text: string) => text.slice(1, text.indexOf("\r\n"));

	it("starts with a BOM and the header in the person's language, one row per task", async () => {
		const w = await world();
		const text = await collect(
			exportTasksCsv(w.ctx, w.ana, { workspaceId: w.ws.id }),
		);
		expect(text.charCodeAt(0)).toBe(0xfeff);
		expect(header(text)).toBe(CSV_COLUMNS.join(","));
		const table = await rows(text);
		expect(table[0]).toEqual([...CSV_COLUMNS]);
		const data = table.slice(1);
		expect(data.map((r) => r[1])).toEqual([
			"SEC-1",
			"OLD-1",
			"WEB-1",
			"WEB-2",
			"WEB-3",
		]);
		const col = (name: (typeof CSV_COLUMNS)[number]) =>
			CSV_COLUMNS.indexOf(name);
		const full = expectDefined(data.find((r) => r[1] === "WEB-2"));
		expect(full[col("Proyecto")]).toBe("Web");
		// A formula never reaches a spreadsheet as one.
		expect(full[col("Título")]).toBe(`'${HYPERLINK}`);
		expect(full[col("Tipo")]).toBe("Tarea");
		expect(full[col("Estado")]).toBeTruthy();
		expect(full[col("Prioridad")]).toBe("Alta");
		expect(full[col("Asignadas")]).toBe("Bob");
		expect(full[col("Responsable")]).toBe("Bob");
		expect(full[col("Etiquetas")]).toBe("frontend");
		expect(full[col("Épica")]).toBe("WEB-1");
		expect(full[col("Ciclo")]).toBe("Ciclo 1");
		expect(full[col("Hito")]).toBe("Launch");
		expect(full[col("Inicio")]).toBe("2026-11-20");
		expect(full[col("Fin")]).toBe("2026-11-30");
		expect(full[col("Estimación")]).toBe("3");
		expect(full[col("Creada")]).toBe(new Date(TEST_EPOCH).toISOString());
		expect(full[col("Completada")]).toBe("");
		expect(full[col("Creada por")]).toBe("Ana");
		expect(full[col("URL")]).toBe(`https://pulso.test/w/${w.ws.slug}/t/WEB-2`);
		const sub = expectDefined(data.find((r) => r[1] === "WEB-3"));
		expect(sub[col("Título")]).toBe('With "quotes"\nand a break');
		expect(sub[col("Padre")]).toBe("WEB-2");
		// The raw text: quotes doubled, the line break inside quotes.
		expect(text).toContain('"With ""quotes""\nand a break"');
		expect(text).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
		expect(text).not.toContain("Trashed");
	});

	it("a guest gets the project in English, without the milestone column", async () => {
		const w = await world();
		const text = await collect(
			exportTasksCsv(w.ctx, w.gus, { projectId: w.web.id }),
		);
		const expected = CSV_COLUMNS_EN.filter((c) => c !== "Milestone");
		expect(header(text)).toBe(expected.join(","));
		const table = await rows(text);
		expect(table.slice(1).map((r) => r.length)).toEqual([
			expected.length,
			expected.length,
			expected.length,
		]);
		expect(text).not.toContain("Launch");
		const full = expectDefined(table.find((r) => r[1] === "WEB-2"));
		expect(full[expected.indexOf("Priority")]).toBe("High");
		expect(full[expected.indexOf("Type")]).toBe("Task");
		expect(full[expected.indexOf("Cycle")]).toBe("Cycle 1");
	});

	it("Pulso itself gets the header in English", async () => {
		const w = await world();
		const text = await collect(
			exportTasksCsv(w.ctx, { kind: "system" }, { workspaceId: w.ws.id }),
		);
		expect(header(text)).toBe(CSV_COLUMNS_EN.join(","));
	});

	it("a person with no language of their own gets the header in English", async () => {
		const w = await world();
		await w.ctx.db
			.update(users)
			.set({ locale: "" })
			.where(eq(users.id, w.anaId));
		const text = await collect(
			exportTasksCsv(w.ctx, w.ana, { workspaceId: w.ws.id }),
		);
		expect(header(text)).toBe(CSV_COLUMNS_EN.join(","));
	});

	it("follows the JSON rules of access", async () => {
		const w = await world();
		expect(
			(
				await rejection(
					collect(exportTasksCsv(w.ctx, w.bob, { workspaceId: w.ws.id })),
				)
			)?.code,
		).toBe("forbidden");
		const hidden = await rejection(
			collect(exportTasksCsv(w.ctx, w.bob, { projectId: w.sec.id })),
		);
		const missing = await rejection(
			collect(exportTasksCsv(w.ctx, w.bob, { projectId: "nope" })),
		);
		expect(hidden?.code).toBe("not_found");
		expect(hidden).toEqual(missing);
		for (const scope of [{ workspaceId: w.ws.id }, { projectId: w.web.id }])
			expect(
				(await rejection(collect(exportTasksCsv(w.ctx, w.token, scope))))?.code,
			).toBe("forbidden");
	});
});

describe("an export that outlives the person's access", () => {
	/** `count` more live tasks in WEB, written straight to the database (fast). */
	async function seedWebTasks(
		w: Awaited<ReturnType<typeof world>>,
		count: number,
	) {
		const statusId = w.web.statuses[0]?.id ?? "";
		const values = Array.from({ length: count }, (_, i) => ({
			id: `bulk-${i}`,
			projectId: w.web.id,
			number: 1_000 + i,
			title: `Masiva ${i}`,
			searchText: `masiva ${i}`,
			statusId,
			priority: "none" as const,
			rank: `b${String(i).padStart(6, "0")}`,
			createdAt: TEST_EPOCH,
			updatedAt: TEST_EPOCH,
		}));
		for (let i = 0; i < values.length; i += 400)
			await w.ctx.db.insert(tasks).values(values.slice(i, i + 400));
	}

	/** Reads `chunks` to the end, counting them; the error that stopped it, if any. */
	async function drain(chunks: AsyncGenerator<string>) {
		let count = 0;
		let text = "";
		try {
			for await (const c of chunks) {
				count++;
				text += c;
			}
			return { count, text, error: undefined };
		} catch (e) {
			return { count, text, error: e as { code?: string } };
		}
	}

	it(`checks access again every ${EXPORT_RECHECK_PAGES} pages and stops when it is gone`, async () => {
		const w = await world();
		await seedWebTasks(w, EXPORT_RECHECK_PAGES * EXPORT_PAGE);
		const csv = exportTasksCsv(w.ctx, w.bob, { projectId: w.web.id });
		const json = exportProjectJson(w.ctx, w.bob, w.web.id);
		// Both have answered (access checked) before Bob loses the project.
		const header = await csv.next();
		const head = await json.next();
		expect(header.done).toBe(false);
		expect(head.done).toBe(false);
		await w.ctx.db
			.update(projects)
			.set({ visibility: "restricted" })
			.where(eq(projects.id, w.web.id));
		const cut = await drain(csv);
		expect(cut.error?.code).toBe("not_found");
		// One chunk per page: the first EXPORT_RECHECK_PAGES pages went out, no more.
		expect(cut.count).toBe(EXPORT_RECHECK_PAGES);
		const cutJson = await drain(json);
		expect(cutJson.error?.code).toBe("not_found");
		expect(cutJson.text).not.toContain('"people"');
	}, 60_000);

	it("a workspace export stops when its admin is no longer one", async () => {
		const w = await world();
		await seedWebTasks(w, EXPORT_RECHECK_PAGES * EXPORT_PAGE);
		// Bob, not Ana: Ana runs the installation, which manages every workspace.
		const role = (r: string) =>
			w.ctx.db
				.update(memberships)
				.set({ role: r })
				.where(eq(memberships.userId, w.bobId));
		await role("admin");
		const csv = exportTasksCsv(w.ctx, w.bob, { workspaceId: w.ws.id });
		expect((await csv.next()).done).toBe(false);
		await role("member");
		const cut = await drain(csv);
		expect(cut.error?.code).toBe("forbidden");
		expect(cut.count).toBe(EXPORT_RECHECK_PAGES);
	}, 60_000);
});
