import {
	cancelImport,
	createWorkspace,
	dialectOf,
	getImport,
	importChunkSizes,
	importJobs,
	loadImportBundle,
	readImportFile,
	startImport,
	tasks,
	uploadImport,
} from "@cactusdeck/pulso-core";
import { forceReadOnly, type TestCtx } from "@cactusdeck/pulso-core/testing";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
	createImportJobs,
	IMPORT_FAIL_RETRY_MS,
	IMPORT_REVIEW_KEEP_MS,
} from "./importJobs";
import { makeTestApp, SETUP_BODY } from "./testing/client";

function jira(n: number): string {
	const lines = ["Summary,Issue key,Issue id,Status,Project key,Created"];
	for (let i = 1; i <= n; i++)
		lines.push(`Tarea ${i},RUN-${i},${i},To Do,RUN,01/Feb/24 10:30 AM`);
	return `${lines.join("\n")}\n`;
}

const stream = (text: string) =>
	new ReadableStream<Uint8Array>({
		start(c) {
			c.enqueue(new TextEncoder().encode(text));
			c.close();
		},
	});

async function boot() {
	const t = await makeTestApp();
	const setup = await t
		.client()
		.post<{ user: { id: string }; workspace: { id: string } }>(
			"/setup",
			SETUP_BODY,
		);
	const admin = {
		kind: "user",
		userId: setup.body.user.id,
		via: "web",
	} as const;
	return { ctx: t.ctx, admin, ws: setup.body.workspace.id };
}

type Booted = Awaited<ReturnType<typeof boot>>;

async function uploaded(b: Booted, n: number) {
	return uploadImport(
		b.ctx,
		b.admin,
		b.ws,
		{ source: "jira", fileName: "x.csv" },
		stream(jira(n)),
	);
}

async function startAsProposed(b: Booted, id: string) {
	const job = await getImport(b.ctx, b.admin, id);
	return startImport(b.ctx, b.admin, id, {
		projects: (job.preview?.projects ?? []).map(
			({ externalId, key, name }) => ({ externalId, key, name }),
		),
	});
}

const count = async (ctx: TestCtx) =>
	(await ctx.db.select({ id: tasks.id }).from(tasks)).length;

describe("import runner", () => {
	it("reads an upload, then writes a started import piece by piece until it is done", async () => {
		const b = await boot();
		const runner = createImportJobs({ ctx: b.ctx });
		const job = await uploaded(b, 450);
		expect(await runner.step()).toBe(true);
		expect((await getImport(b.ctx, b.admin, job.id)).state).toBe("ready");
		expect(await runner.step()).toBe(false);
		await startAsProposed(b, job.id);
		await runner.runNow();
		expect(await count(b.ctx)).toBe(450);
		expect((await getImport(b.ctx, b.admin, job.id)).state).toBe("done");
	});

	it("a runner that dies after two pieces is replaced by one that finishes without duplicates", async () => {
		const b = await boot();
		const first = createImportJobs({ ctx: b.ctx });
		const job = await uploaded(b, 450);
		await first.step();
		await startAsProposed(b, job.id);
		await first.step();
		await first.step();
		// Two pieces: 400 tasks (100 on PostgreSQL).
		expect(await count(b.ctx)).toBe(
			2 * importChunkSizes(dialectOf(b.ctx.db)).tasks,
		);
		// The process restarts: a new runner, nothing in memory.
		const second = createImportJobs({ ctx: b.ctx });
		await second.runNow();
		expect(await count(b.ctx)).toBe(450);
		const numbers = (await b.ctx.db.select({ n: tasks.number }).from(tasks))
			.map((r) => r.n)
			.sort((x, y) => x - y);
		expect(numbers).toEqual(Array.from({ length: 450 }, (_, i) => i + 1));
	});

	it("an import whose file is gone after a restart fails with a message, and the runner carries on", async () => {
		const b = await boot();
		const error = vi.fn();
		const before = createImportJobs({ ctx: b.ctx });
		const job = await uploaded(b, 3);
		await before.step();
		// Restarted: the new runner has no copy of the file in memory.
		const runner = createImportJobs({ ctx: b.ctx, error });
		await startAsProposed(b, job.id);
		const [row] = await b.ctx.db
			.select()
			.from(importJobs)
			.where(eq(importJobs.id, job.id));
		await b.ctx.files.delete(row?.storageKey ?? "");
		await runner.runNow();
		expect(await getImport(b.ctx, b.admin, job.id)).toMatchObject({
			state: "failed",
			error: { es: "No encontramos el archivo de esta importación" },
		});
		expect(await runner.step()).toBe(false);
		// A message Pulso wrote itself is not an unexpected failure.
		expect(error).not.toHaveBeenCalled();
	});

	it("holds at most one file in memory: never while reading another, never while idle", async () => {
		const b = await boot();
		// What the runner holds each time it starts parsing a file.
		const heldAtParse: (string | null)[] = [];
		const runner = createImportJobs({
			ctx: b.ctx,
			files: {
				read: (ctx, id) => {
					heldAtParse.push(runner.held());
					return readImportFile(ctx, id);
				},
				load: (ctx, id) => {
					heldAtParse.push(runner.held());
					return loadImportBundle(ctx, id);
				},
			},
		});
		const a = await uploaded(b, 450);
		await runner.step();
		// Waiting in review: the copy read for the review is kept for the start.
		expect(runner.held()).toBe(a.id);
		await startAsProposed(b, a.id);
		await runner.step();
		expect(runner.held()).toBe(a.id);
		// An upload in another workspace while A runs: A's copy goes before B is read.
		const other = await createWorkspace(b.ctx, b.admin, { name: "Otro" });
		const otherJob = await uploadImport(
			b.ctx,
			b.admin,
			other.id,
			{ source: "jira", fileName: "y.csv" },
			stream(jira(3)),
		);
		await runner.step();
		// Only B's copy, for its review.
		expect(runner.held()).toBe(otherJob.id);
		// A goes on from its file, read again (B's copy goes first).
		await runner.runNow();
		expect((await getImport(b.ctx, b.admin, a.id)).state).toBe("done");
		expect(await count(b.ctx)).toBe(450);
		// Every parse started with nothing else in memory; idle, it holds nothing.
		expect(heldAtParse.length).toBeGreaterThanOrEqual(3);
		expect(heldAtParse.every((h) => h === null)).toBe(true);
		expect(await runner.step()).toBe(false);
		expect(runner.held()).toBeNull();
	});

	it("parses a file once: the copy read for the review is the one the import writes", async () => {
		const b = await boot();
		const parsed = { read: 0, load: 0 };
		const runner = createImportJobs({
			ctx: b.ctx,
			files: {
				read: (ctx, id) => {
					parsed.read++;
					return readImportFile(ctx, id);
				},
				load: (ctx, id) => {
					parsed.load++;
					return loadImportBundle(ctx, id);
				},
			},
		});
		const job = await uploaded(b, 450);
		await runner.step();
		// The admin reviews for a while: idle passes keep the copy.
		b.ctx.advance(IMPORT_REVIEW_KEEP_MS - 1000);
		expect(await runner.step()).toBe(false);
		expect(runner.held()).toBe(job.id);
		await startAsProposed(b, job.id);
		await runner.runNow();
		expect((await getImport(b.ctx, b.admin, job.id)).state).toBe("done");
		expect(await count(b.ctx)).toBe(450);
		expect(parsed).toEqual({ read: 1, load: 0 });
		expect(runner.held()).toBeNull();
	});

	it("a review left too long or discarded leaves memory; its start reads the file again", async () => {
		const b = await boot();
		const runner = createImportJobs({ ctx: b.ctx });
		const late = await uploaded(b, 3);
		await runner.step();
		expect(runner.held()).toBe(late.id);
		b.ctx.advance(IMPORT_REVIEW_KEEP_MS + 1);
		expect(await runner.step()).toBe(false);
		expect(runner.held()).toBeNull();
		await startAsProposed(b, late.id);
		await runner.runNow();
		expect((await getImport(b.ctx, b.admin, late.id)).state).toBe("done");

		const dropped = await uploaded(b, 3);
		await runner.step();
		expect(runner.held()).toBe(dropped.id);
		await cancelImport(b.ctx, b.admin, dropped.id);
		expect(await runner.step()).toBe(false);
		expect(runner.held()).toBeNull();
	});

	it("a cancelled import's file is dropped from memory at its next step", async () => {
		const b = await boot();
		const runner = createImportJobs({ ctx: b.ctx });
		const job = await uploaded(b, 450);
		await runner.step();
		await startAsProposed(b, job.id);
		await runner.step();
		expect(runner.held()).toBe(job.id);
		await cancelImport(b.ctx, b.admin, job.id);
		await runner.runNow();
		expect(runner.held()).toBeNull();
	});

	it("a failure the database refuses to write down ends the pass, backs off and is said once", async () => {
		const b = await boot();
		const error = vi.fn();
		let reads = 0;
		const runner = createImportJobs({
			ctx: b.ctx,
			error,
			files: {
				read: async () => {
					reads++;
					throw new Error("archivo roto");
				},
				load: loadImportBundle,
			},
		});
		const job = await uploaded(b, 3);
		await forceReadOnly(b.ctx, true);
		try {
			// The failure cannot be written: the pass ends instead of parsing again at once.
			expect(await runner.step()).toBe(false);
			expect(reads).toBe(1);
			expect(await runner.runNow()).toBe(true);
			expect(reads).toBe(1);
			expect(error).toHaveBeenCalledTimes(2);
			// After the wait it tries again, without saying it all again.
			b.ctx.advance(IMPORT_FAIL_RETRY_MS);
			await runner.runNow();
			expect(reads).toBe(2);
			expect(error).toHaveBeenCalledTimes(2);
		} finally {
			await forceReadOnly(b.ctx, false);
		}
		// The database writes again: the failure is written down at the next try.
		b.ctx.advance(IMPORT_FAIL_RETRY_MS);
		await runner.runNow();
		expect(reads).toBe(3);
		expect(await getImport(b.ctx, b.admin, job.id)).toMatchObject({
			state: "failed",
			// The cause goes to the log; the person reads why, in their language.
			error: {
				es: "La importación se detuvo por un error inesperado",
				en: "The import stopped because of an unexpected error",
			},
		});
		expect(await runner.step()).toBe(false);
	});

	it("stop() lets the piece in progress finish and starts no other; kick() before start() does nothing", async () => {
		const b = await boot();
		const runner = createImportJobs({ ctx: b.ctx });
		const job = await uploaded(b, 450);
		runner.kick();
		await new Promise((r) => setTimeout(r, 20));
		expect((await getImport(b.ctx, b.admin, job.id)).state).toBe("uploaded");
		runner.start();
		const stopping = runner.stop();
		await stopping;
		expect(await runner.runNow()).toBe(false);
	});
});
