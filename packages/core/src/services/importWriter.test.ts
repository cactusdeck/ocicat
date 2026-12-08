import {
	IMPORT_CHUNK_COMMENTS,
	IMPORT_CHUNK_TASKS,
	type ImportJobDTO,
	type StartImportInput,
} from "@cactusdeck/pulso-shared";
import { asc, eq, isNotNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dialectOf } from "../db/dialect";
import {
	comments,
	importItems,
	labels,
	mailOutbox,
	notifications,
	projects,
	subscriptions,
	taskAssignees,
	taskEvents,
	taskLabels,
	tasks,
	users,
	webhookDeliveries,
	webhookEventDeliveries,
} from "../db/schema";
import {
	expectDefined,
	makeAgentWebhook,
	seedLabel,
	seedMembership,
	seedSetup,
	seedUser,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { byteStream, importFixture, jiraCsv } from "../testing/importFixtures";
import { as } from "../testing/taskFixtures";
import {
	getImport,
	loadImportBundle,
	readImportFile,
	startImport,
	uploadImport,
} from "./imports";
import { importChunkSizes, runImportChunk } from "./importWriter";
import { createWebhook } from "./webhooks";

const at = (iso: string) => Date.parse(iso);

async function setup() {
	const ctx = await createTestCtx();
	const { user, workspace } = await seedSetup(ctx);
	const admin = as(user.id);
	const bruno = await seedUser(ctx, { name: "Bruno Diaz" });
	await seedMembership(ctx, { workspaceId: workspace.id, userId: bruno.id });
	return { ctx, admin, adminId: user.id, ws: workspace, bruno };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Uploads, reads and starts an import of `text` as proposed (with `edit` applied). */
async function started(
	s: Setup,
	text: string,
	edit: (input: StartImportInput) => StartImportInput = (i) => i,
	source: "jira" | "linear" | "trello" = "jira",
): Promise<ImportJobDTO> {
	const job = await uploadImport(
		s.ctx,
		s.admin,
		s.ws.id,
		{ source, fileName: "f" },
		byteStream(text),
	);
	await readImportFile(s.ctx, job.id);
	const preview = expectDefined(
		(await getImport(s.ctx, s.admin, job.id)).preview,
	);
	return startImport(
		s.ctx,
		s.admin,
		job.id,
		edit({
			projects: preview.projects.map(({ externalId, key, name }) => ({
				externalId,
				key,
				name,
			})),
			statuses: preview.statuses.map(
				({ projectExternalId, externalId, category }) => ({
					projectExternalId,
					externalId,
					category,
				}),
			),
			people: preview.people.map(({ externalId, memberId }) => ({
				externalId,
				memberId,
			})),
		}),
	);
}

/** Runs the pieces with one bundle; returns how many pieces it took. */
async function runAll(ctx: TestCtx, id: string, max = 1000) {
	const bundle = await loadImportBundle(ctx, id);
	for (let n = 1; n <= max; n++)
		if ((await runImportChunk(ctx, id, bundle)) === "done") return n;
	return max;
}

/**
 * Children before their parents, by the piece size `n` (pieces of 200: 500
 * tasks a minute apart in pieces of 1–200, 201–400, 401–500; the first 220
 * point to the last two, 500 a task and 499 an epic: two link pieces).
 */
function linkFixture(n: number) {
	const total = (n * 5) / 2;
	// Just over a piece, and even: half point to the task, half to the epic.
	const early = n + 2 * Math.ceil(n / 20);
	const epic = total - 1;
	const parent = total;
	return {
		total,
		early,
		epic,
		parent,
		csv: jiraCsv({
			tasks: total,
			type: (i) => (i === epic ? "Epic" : "Task"),
			parent: (i) => (i > early ? null : i % 2 ? parent : epic),
		}),
	};
}

async function taskByNumber(ctx: TestCtx, key: string, number: number) {
	const rows = await ctx.db
		.select({ task: tasks })
		.from(tasks)
		.innerJoin(projects, eq(projects.id, tasks.projectId))
		.where(eq(projects.key, key));
	return expectDefined(
		rows.find((r) => r.task.number === number)?.task,
		`${key}-${number}`,
	);
}

describe("writing an import", () => {
	it("keeps numbers by creation date, dates, type, priority, status, labels, people, parent, epic and comments", async () => {
		const s = await setup();
		// "BUG" exists already: the import reuses it instead of making "bug".
		const bug = await seedLabel(s.ctx, { workspaceId: s.ws.id, name: "BUG" });
		const job = await started(s, importFixture("jira.csv"));
		await runAll(s.ctx, job.id);

		const epic = await taskByNumber(s.ctx, "ABC", 1);
		expect(epic).toMatchObject({ title: "Redesigned checkout", type: "epic" });
		const story = await taskByNumber(s.ctx, "ABC", 2);
		expect(story).toMatchObject({
			title: "Card payment",
			type: "story",
			priority: "medium",
			estimate: 5,
			epicId: epic.id,
			parentId: null,
			createdBy: null,
			createdAt: at("2024-01-05T10:00:00.000Z"),
			completedAt: at("2024-01-20T16:45:00.000Z"),
			updatedAt: at("2024-01-20T16:45:00.000Z"),
			description:
				"Accept Visa and Mastercard.\n\n---\n\nImportado de Jira: ABC-2",
		});
		// The sub-task comes before its parent in the file and still finds it.
		const sub = await taskByNumber(s.ctx, "ABC", 3);
		expect(sub).toMatchObject({
			title: "Validate CVV",
			priority: "high",
			parentId: story.id,
			completedAt: null,
		});
		// Ana Perez is not mapped: the description says who had it.
		expect(sub.description).toBe(
			"Asignada originalmente a Ana Perez\n\nImportado de Jira: ABC-3",
		);
		const wontDo = await taskByNumber(s.ctx, "ABC", 4);
		expect(wontDo).toMatchObject({
			type: "bug",
			priority: "urgent",
			completedAt: at("2024-01-25T09:00:00.000Z"),
		});
		expect((await taskByNumber(s.ctx, "ABC", 5)).dueDate).toBe("2024-03-15");
		expect((await taskByNumber(s.ctx, "OPS", 1)).title).toBe(
			"Renew certificates",
		);

		// Bruno is mapped: he has the story.
		expect(
			await s.ctx.db
				.select({ userId: taskAssignees.userId })
				.from(taskAssignees)
				.where(eq(taskAssignees.taskId, story.id)),
		).toEqual([{ userId: s.bruno.id }]);
		expect(
			await s.ctx.db
				.select()
				.from(taskAssignees)
				.where(eq(taskAssignees.taskId, sub.id)),
		).toEqual([]);

		const labelNames = async (taskId: string) =>
			(
				await s.ctx.db
					.select({ name: labels.name })
					.from(taskLabels)
					.innerJoin(labels, eq(labels.id, taskLabels.labelId))
					.where(eq(taskLabels.taskId, taskId))
			)
				.map((l) => l.name)
				.sort();
		expect(await labelNames(story.id)).toEqual(["frontend", "payments"]);
		expect(await labelNames(wontDo.id)).toEqual([bug.name]);
		expect(
			(await s.ctx.db.select().from(labels)).map((l) => l.name).sort(),
		).toEqual(["BUG", "frontend", "payments"]);

		// Comments in order, with their dates; an author not mapped writes through Pulso.
		const said = await s.ctx.db
			.select()
			.from(comments)
			.where(eq(comments.taskId, story.id))
			.orderBy(asc(comments.createdAt), asc(comments.id));
		expect(said.map((c) => [c.authorId, c.createdAt, c.body])).toEqual([
			[s.bruno.id, at("2024-02-01T10:30:00.000Z"), "text with ; inside"],
			[
				null,
				at("2024-02-02T09:05:00.000Z"),
				"**557058:cccc-3333** escribió:\n\nFirst line\nsecond line",
			],
		]);

		// One `created` per task, by "Jira", at the original date; nothing else.
		const history = await s.ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, story.id));
		expect(
			history.map((e) => [e.kind, e.via, e.actorId, e.clientName, e.createdAt]),
		).toEqual([
			["created", "system", null, "Jira", at("2024-01-05T10:00:00.000Z")],
		]);
		expect(await s.ctx.db.select().from(taskEvents)).toHaveLength(6);

		const done = await getImport(s.ctx, s.admin, job.id);
		expect(done).toMatchObject({
			state: "done",
			total: 6,
			done: 6,
			error: null,
			finishedAt: s.ctx.now(),
		});
		expect(done.result).toMatchObject({ created: 6, comments: 3, skipped: [] });
		// The next number follows the imported ones.
		const [abc] = await s.ctx.db
			.select()
			.from(projects)
			.where(eq(projects.key, "ABC"));
		expect(abc?.nextNumber).toBe(6);
	});

	it("sends no notice, mail, webhook or agent wake-up, and nobody starts following", async () => {
		const s = await setup();
		await createWebhook(s.ctx, s.admin, s.ws.id, {
			url: "https://hooks.example.com/x",
			events: [
				"task.created",
				"task.updated",
				"task.status_changed",
				"comment.created",
			],
		});
		// Bruno is an agent with a webhook: being assigned would wake him.
		await makeAgentWebhook(s.ctx, { userId: s.bruno.id });
		const job = await started(s, importFixture("jira.csv"));
		s.ctx.published.length = 0;
		await runAll(s.ctx, job.id);
		expect(await s.ctx.db.select().from(notifications)).toEqual([]);
		expect(await s.ctx.db.select().from(mailOutbox)).toEqual([]);
		expect(await s.ctx.db.select().from(webhookEventDeliveries)).toEqual([]);
		expect(await s.ctx.db.select().from(webhookDeliveries)).toEqual([]);
		expect(await s.ctx.db.select().from(subscriptions)).toEqual([]);
		expect(s.ctx.sent).toEqual([]);
		// No event per task: one per project and piece, and the import's own to the admin.
		expect(
			s.ctx.published.filter(
				(p) => p.event.type === "task" || p.event.type === "comments",
			),
		).toEqual([]);
		const projectIds = (
			await s.ctx.db.select({ id: projects.id }).from(projects)
		)
			.map((p) => p.id)
			.sort();
		expect(
			s.ctx.published
				.filter((p) => p.event.type === "project")
				.map((p) =>
					p.event.type === "project" ? [p.event.op, p.event.projectId] : [],
				)
				.sort(),
		).toEqual(projectIds.map((id) => ["updated", id]).sort());
		const own = s.ctx.published.filter((p) => p.event.type === "import");
		expect(own.length).toBeGreaterThan(0);
		for (const item of own) {
			expect(item.to).toBe(s.adminId);
			expect(item.event).toEqual({
				type: "import",
				workspaceId: s.ws.id,
				importId: job.id,
				at: s.ctx.now(),
			});
		}
	});

	it("pieces of 200 tasks and 1,000 comments on SQLite, smaller on PostgreSQL (each statement is a round trip there)", () => {
		expect(importChunkSizes("sqlite")).toEqual({
			tasks: IMPORT_CHUNK_TASKS,
			comments: IMPORT_CHUNK_COMMENTS,
		});
		const pg = importChunkSizes("postgres");
		expect(pg.tasks).toBeLessThan(IMPORT_CHUNK_TASKS);
		expect(pg.comments).toBeLessThan(IMPORT_CHUNK_COMMENTS);
		// Same mix as SQLite: a task's three comments always fit with it.
		expect(pg.comments / pg.tasks).toBe(
			IMPORT_CHUNK_COMMENTS / IMPORT_CHUNK_TASKS,
		);
	});

	it("writes at most a piece's tasks and comments per piece, one live event per project and piece", async () => {
		const s = await setup();
		const size = importChunkSizes(dialectOf(s.ctx.db));
		const job = await started(
			s,
			jiraCsv({ tasks: 450, comments: 3, projects: 2 }),
		);
		const bundle = await loadImportBundle(s.ctx, job.id);
		const sizes: [number, number][] = [];
		let tasksBefore = 0;
		let commentsBefore = 0;
		for (;;) {
			s.ctx.published.length = 0;
			const r = await runImportChunk(s.ctx, job.id, bundle);
			const t = (await s.ctx.db.select({ id: tasks.id }).from(tasks)).length;
			const c = (await s.ctx.db.select({ id: comments.id }).from(comments))
				.length;
			sizes.push([t - tasksBefore, c - commentsBefore]);
			tasksBefore = t;
			commentsBefore = c;
			const touched = s.ctx.published.filter((p) => p.event.type === "project");
			expect(touched.length).toBeLessThanOrEqual(2);
			if (r === "done") break;
		}
		for (const [t, c] of sizes) {
			expect(t).toBeLessThanOrEqual(size.tasks);
			expect(c).toBeLessThanOrEqual(size.comments);
		}
		expect(tasksBefore).toBe(450);
		expect(commentsBefore).toBe(1350);
		// 3 comments per task: a piece's tasks and their comments make the first piece.
		expect(sizes[0]).toEqual([size.tasks, 3 * size.tasks]);
		const done = await getImport(s.ctx, s.admin, job.id);
		expect(done.done).toBe(450);
		const numbers = (
			await s.ctx.db
				.select({ projectId: tasks.projectId, number: tasks.number })
				.from(tasks)
		).map((t) => `${t.projectId}:${t.number}`);
		expect(new Set(numbers).size).toBe(450);
	});

	it("splits the comments of one task over pieces, in order", async () => {
		const s = await setup();
		// A fifth more comments than one piece holds: two pieces.
		const count = (importChunkSizes(dialectOf(s.ctx.db)).comments * 6) / 5;
		const job = await started(s, jiraCsv({ tasks: 1, comments: count }));
		expect(await runAll(s.ctx, job.id)).toBe(2);
		const said = await s.ctx.db
			.select()
			.from(comments)
			.orderBy(asc(comments.createdAt), asc(comments.id));
		expect(said).toHaveLength(count);
		// Ana Perez is no member here: her comments say who wrote them.
		expect(said.map((c) => c.body)).toEqual(
			Array.from(
				{ length: count },
				(_, k) => `**Ana Perez** escribió:\n\nComment ${k + 1} of task 1`,
			),
		);
		expect((await getImport(s.ctx, s.admin, job.id)).result?.comments).toBe(
			count,
		);
	});

	it("resumes after a restart without writing anything twice", async () => {
		const s = await setup();
		const job = await started(s, jiraCsv({ tasks: 450, comments: 2 }));
		const before = await loadImportBundle(s.ctx, job.id);
		expect(await runImportChunk(s.ctx, job.id, before)).toBe("more");
		expect(await runImportChunk(s.ctx, job.id, before)).toBe("more");
		// The process dies: the bundle in memory is lost and the file is read again.
		await runAll(s.ctx, job.id);
		expect(await s.ctx.db.select({ id: tasks.id }).from(tasks)).toHaveLength(
			450,
		);
		expect(
			await s.ctx.db.select({ id: comments.id }).from(comments),
		).toHaveLength(900);
		expect(
			await s.ctx.db
				.select()
				.from(importItems)
				.where(eq(importItems.importId, job.id)),
		).toHaveLength(450);
		const numbers = (
			await s.ctx.db.select({ number: tasks.number }).from(tasks)
		)
			.map((t) => t.number)
			.sort((a, b) => a - b);
		expect(numbers).toEqual(Array.from({ length: 450 }, (_, i) => i + 1));
		expect((await getImport(s.ctx, s.admin, job.id)).state).toBe("done");
		// A piece run again after the end does nothing.
		expect(await runImportChunk(s.ctx, job.id, before)).toBe("done");
		expect(await s.ctx.db.select({ id: tasks.id }).from(tasks)).toHaveLength(
			450,
		);
	});

	it("adjusts what the domain refuses and says so in the review", async () => {
		const s = await setup();
		const longTitle = "T".repeat(250);
		const manyLabels = Array.from({ length: 25 }, (_, i) => `l${i}`);
		const header = [
			"Summary",
			"Issue key",
			"Issue id",
			"Issue Type",
			"Status",
			"Project key",
			"Custom field (Story Points)",
			"Description",
			"Parent id",
			"Comment",
			...manyLabels.map(() => "Labels"),
		];
		const row = (cells: string[]) =>
			cells.map((c) => `"${c.replaceAll('"', '""')}"`).join(",");
		const blank = manyLabels.map(() => "");
		const csv = [
			header.join(","),
			row([
				longTitle,
				"XX-1",
				"1",
				"Task",
				"To Do",
				"XX",
				"2.5",
				"D".repeat(60_000),
				"",
				`01/Feb/24 10:30 AM;acc;${"C".repeat(12_000)}`,
				...manyLabels.map((l, i) => (i === 0 ? "L".repeat(50) : l)),
			]),
			row([
				" ",
				"XX-2",
				"2",
				"Epic",
				"To Do",
				"XX",
				"150",
				"Hello <@abc> and <@def>",
				"",
				"",
				...blank,
			]),
			row([
				"Child from the other project",
				"XX-3",
				"3",
				"Task",
				"To Do",
				"XX",
				"",
				"",
				"5",
				"",
				...blank,
			]),
			row([
				"Epic of an epic",
				"XX-4",
				"4",
				"Epic",
				"To Do",
				"XX",
				"",
				"",
				"2",
				"",
				...blank,
			]),
			row([
				"Outsider",
				"YY-1",
				"5",
				"Task",
				"To Do",
				"YY",
				"",
				"",
				"",
				"",
				...blank,
			]),
			row([
				"Cycle A",
				"XX-5",
				"6",
				"Task",
				"To Do",
				"XX",
				"",
				"",
				"7",
				"",
				...blank,
			]),
			row([
				"Cycle B",
				"XX-6",
				"7",
				"Task",
				"To Do",
				"XX",
				"",
				"",
				"6",
				"",
				...blank,
			]),
		].join("\n");
		const job = await uploadImport(
			s.ctx,
			s.admin,
			s.ws.id,
			{ source: "jira", fileName: "f" },
			byteStream(csv),
		);
		await readImportFile(s.ctx, job.id);
		const preview = expectDefined(
			(await getImport(s.ctx, s.admin, job.id)).preview,
		);
		expect(preview.warnings.map((w) => w.es)).toEqual(
			expect.arrayContaining([
				"1 título pasa de 200 caracteres y se recorta.",
				"1 tarea no tiene título: se importa como «(sin título)».",
				"1 descripción no cabe en 50.000 caracteres y se recorta.",
				"1 tarea tiene más de 20 etiquetas: se importan las 20 primeras.",
				"1 etiqueta pasa de 40 caracteres y se recorta.",
				"1 estimación no es un número entero y se redondea.",
				"1 estimación está fuera de 0–100 y se deja vacía.",
				"1 comentario pasa de 10.000 caracteres y se recorta.",
			]),
		);
		await startImport(s.ctx, s.admin, job.id, {
			projects: preview.projects.map(({ externalId, key, name }) => ({
				externalId,
				key,
				name,
			})),
			statuses: [],
			people: [],
		});
		await runAll(s.ctx, job.id);
		const first = await taskByNumber(s.ctx, "XX", 1);
		expect(first.title).toBe(`${"T".repeat(199)}…`);
		expect(first.title).toHaveLength(200);
		expect(first.estimate).toBe(3);
		expect(first.description.length).toBeLessThanOrEqual(50_000);
		expect(
			first.description.endsWith("…\n\n---\n\nImportado de Jira: XX-1"),
		).toBe(true);
		const firstLabels = await s.ctx.db
			.select({ name: labels.name })
			.from(taskLabels)
			.innerJoin(labels, eq(labels.id, taskLabels.labelId))
			.where(eq(taskLabels.taskId, first.id));
		expect(firstLabels).toHaveLength(20);
		expect(firstLabels.map((l) => l.name)).toContain(`${"L".repeat(39)}…`);
		const [long] = await s.ctx.db
			.select()
			.from(comments)
			.where(eq(comments.taskId, first.id));
		expect(long?.body.length).toBeLessThanOrEqual(10_000);
		const second = await taskByNumber(s.ctx, "XX", 2);
		expect(second).toMatchObject({ title: "(sin título)", estimate: null });
		// A mention that is not one of ours never becomes one.
		expect(second.description).toContain("Hello <\\@abc> and <\\@def>");

		const result = expectDefined(
			(await getImport(s.ctx, s.admin, job.id)).result,
		);
		expect(
			result.skipped.map((s) => ({ ref: s.ref, reason: s.reason.es })),
		).toEqual(
			expect.arrayContaining([
				{
					ref: "XX-3",
					reason:
						"Su padre está en otro proyecto (YY-1); se importó sin padre.",
				},
				{
					ref: "XX-4",
					reason: "Una épica no puede tener épica (XX-2); se importó sin ella.",
				},
				{
					ref: "XX-6",
					reason: "Su padre (XX-5) cerraría un ciclo; se importó sin padre.",
				},
			]),
		);
		expect(result.skipped).toHaveLength(3);
		expect((await taskByNumber(s.ctx, "XX", 5)).parentId).toBe(
			(await taskByNumber(s.ctx, "XX", 6)).id,
		);
		expect((await taskByNumber(s.ctx, "XX", 6)).parentId).toBeNull();
		expect((await taskByNumber(s.ctx, "XX", 3)).parentId).toBeNull();
		expect((await taskByNumber(s.ctx, "XX", 4)).epicId).toBeNull();
	});

	it("writes where each task came from, who had it and who wrote a comment in the language of who started it", async () => {
		const s = await setup();
		await s.ctx.db
			.update(users)
			.set({ locale: "en" })
			.where(eq(users.id, s.adminId));
		const job = await started(s, importFixture("jira.csv"));
		await runAll(s.ctx, job.id);
		expect((await taskByNumber(s.ctx, "ABC", 2)).description).toBe(
			"Accept Visa and Mastercard.\n\n---\n\nImported from Jira: ABC-2",
		);
		const ana = expectDefined(
			job.preview?.people.find((p) => p.externalId === "557058:aaaa-1111"),
		).name;
		expect((await taskByNumber(s.ctx, "ABC", 3)).description).toBe(
			`Originally assigned to ${ana}\n\nImported from Jira: ABC-3`,
		);
		const story = await taskByNumber(s.ctx, "ABC", 2);
		const said = await s.ctx.db
			.select({ body: comments.body })
			.from(comments)
			.where(eq(comments.taskId, story.id));
		expect(
			said.filter((c) => c.body.startsWith("**557058:cccc-3333** wrote:\n\n")),
		).toHaveLength(1);
		// The one task's title (the first cell of the second line) left blank.
		const untitled = jiraCsv({ tasks: 1 }).replace(/\n[^,\n]*,/, "\n,");
		const second = await started(s, untitled);
		expect(second.preview?.warnings).toContainEqual({
			es: "1 tarea no tiene título: se importa como «(sin título)».",
			en: "1 task has no title: it is imported as “(untitled)”.",
		});
	});

	it("a parent or an epic created after its child, in a later piece, is linked in the final pieces", async () => {
		const s = await setup();
		const f = linkFixture(importChunkSizes(dialectOf(s.ctx.db)).tasks);
		const job = await started(s, f.csv);
		expect(await runAll(s.ctx, job.id)).toBe(5);
		const epic = await taskByNumber(s.ctx, "GEN", f.epic);
		const parent = await taskByNumber(s.ctx, "GEN", f.parent);
		const early = await s.ctx.db
			.select({
				number: tasks.number,
				parentId: tasks.parentId,
				epicId: tasks.epicId,
			})
			.from(tasks)
			.where(eq(tasks.projectId, parent.projectId));
		for (const t of early) {
			const expected =
				t.number > f.early
					? { parentId: null, epicId: null }
					: t.number % 2
						? { parentId: parent.id, epicId: null }
						: { parentId: null, epicId: epic.id };
			expect({ n: t.number, parentId: t.parentId, epicId: t.epicId }).toEqual({
				n: t.number,
				...expected,
			});
		}
		expect((await getImport(s.ctx, s.admin, job.id)).result?.skipped).toEqual(
			[],
		);
	});

	it("a restart in the middle of the link pieces links everything once", async () => {
		const s = await setup();
		const size = importChunkSizes(dialectOf(s.ctx.db)).tasks;
		const f = linkFixture(size);
		const job = await started(s, f.csv);
		const before = await loadImportBundle(s.ctx, job.id);
		// The three task pieces and the first link piece, then the process dies.
		for (let n = 0; n < 4; n++)
			expect(await runImportChunk(s.ctx, job.id, before)).toBe("more");
		const half = await s.ctx.db
			.select({ id: tasks.id })
			.from(tasks)
			.where(isNotNull(tasks.parentId));
		const halfEpics = await s.ctx.db
			.select({ id: tasks.id })
			.from(tasks)
			.where(isNotNull(tasks.epicId));
		expect(half.length + halfEpics.length).toBe(size);
		// A new process reads the file again and finishes with the last link piece.
		expect(await runAll(s.ctx, job.id)).toBe(1);
		const parent = await taskByNumber(s.ctx, "GEN", f.parent);
		const epic = await taskByNumber(s.ctx, "GEN", f.epic);
		expect(
			await s.ctx.db
				.select({ id: tasks.id })
				.from(tasks)
				.where(eq(tasks.parentId, parent.id)),
		).toHaveLength(f.early / 2);
		expect(
			await s.ctx.db
				.select({ id: tasks.id })
				.from(tasks)
				.where(eq(tasks.epicId, epic.id)),
		).toHaveLength(f.early / 2);
		expect(await s.ctx.db.select({ id: tasks.id }).from(tasks)).toHaveLength(
			f.total,
		);
		expect((await getImport(s.ctx, s.admin, job.id)).state).toBe("done");
	});

	it("an import from Trello and from Linear lands too", async () => {
		const s = await setup();
		const trello = await started(
			s,
			importFixture("trello.json"),
			(i) => i,
			"trello",
		);
		await runAll(s.ctx, trello.id);
		expect((await getImport(s.ctx, s.admin, trello.id)).state).toBe("done");
		const linear = await started(
			s,
			importFixture("linear.csv"),
			(i) => i,
			"linear",
		);
		await runAll(s.ctx, linear.id);
		const done = await getImport(s.ctx, s.admin, linear.id);
		expect(done).toMatchObject({ state: "done", total: 6, done: 6 });
		const sub = await taskByNumber(s.ctx, "ENG", 4);
		expect(sub.description).toContain("Importado de Linear: ENG-4");
	});
});
