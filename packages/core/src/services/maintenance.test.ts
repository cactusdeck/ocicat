import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	attachments,
	brandAssets,
	invitations,
	notifications,
	passwordResets,
	sessions,
	tasks,
} from "../db/schema";
import {
	makeNotification,
	seedInvitation,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { gifImage, pngImage } from "../testing/images";
import { as, setupTasks } from "../testing/taskFixtures";
import {
	addBrandAsset,
	getBrandAsset,
	updateInstanceAppearance,
	updateWorkspaceAppearance,
} from "./appearance";
import {
	hasStoredFiles,
	purgeDeletedTasks,
	purgeExpired,
	purgeOrphanFiles,
	purgeUnusedBrandAssets,
} from "./maintenance";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

async function setup() {
	const s = await setupTasks();
	const statusId = s.status("Por hacer").id;
	/** A task deleted `ageMs` ago, with one stored attachment. */
	const deletedTask = async (title: string, ageMs: number | null) => {
		const task = await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId,
			title,
			deletedAt: ageMs === null ? null : s.ctx.now() - ageMs,
		});
		const key = crypto.randomUUID();
		await s.ctx.files.put(key, new Uint8Array([1, 2, 3]));
		await s.ctx.db.insert(attachments).values({
			id: crypto.randomUUID(),
			taskId: task.id,
			uploadedBy: null,
			name: "a.txt",
			contentType: "text/plain",
			size: 3,
			storageKey: key,
			createdAt: s.ctx.now(),
		});
		return { task, key };
	};
	return { ...s, statusId, deletedTask };
}

describe("purgeDeletedTasks", () => {
	it("keeps a task deleted 29 days ago and removes one deleted 31 days ago with its file", async () => {
		const s = await setup();
		const recent = await s.deletedTask("Recent", 29 * DAY);
		const old = await s.deletedTask("Old", 31 * DAY);
		const alive = await s.deletedTask("Viva", null);

		const out = await purgeDeletedTasks(s.ctx, 30 * DAY);

		expect(out).toEqual({ tasks: 1, files: 1 });
		const left = (await s.ctx.db.select({ id: tasks.id }).from(tasks)).map(
			(t) => t.id,
		);
		expect(left.sort()).toEqual([recent.task.id, alive.task.id].sort());
		expect(await s.ctx.files.get(old.key)).toBeNull();
		expect(await s.ctx.files.get(recent.key)).not.toBeNull();
		expect(await s.ctx.files.get(alive.key)).not.toBeNull();
		const rows = await s.ctx.db.select().from(attachments);
		expect(rows.map((r) => r.storageKey).sort()).toEqual(
			[recent.key, alive.key].sort(),
		);
	});

	it("clears epic_id on the tasks of a purged epic and leaves other epics alone", async () => {
		const s = await setup();
		const gone = await s.deletedTask("Old epic", 40 * DAY);
		const kept = await s.deletedTask("Live epic", null);
		const link = (title: string, epicId: string) =>
			seedTask(s.ctx, {
				projectId: s.project.id,
				statusId: s.statusId,
				title,
				epicId,
			});
		const a = await link("From the old one", gone.task.id);
		const b = await link("From the live one", kept.task.id);
		await purgeDeletedTasks(s.ctx, 30 * DAY);
		const epicOf = async (id: string) =>
			(await s.ctx.db.select().from(tasks).where(eq(tasks.id, id)))[0]?.epicId;
		expect(await epicOf(a.id)).toBeNull();
		expect(await epicOf(b.id)).toBe(kept.task.id);
	});

	it("cascades notices of the purged task and detaches its sub-tasks", async () => {
		const s = await setup();
		const old = await s.deletedTask("Old", 40 * DAY);
		const child = await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.statusId,
			title: "Child",
			parentId: old.task.id,
		});
		await makeNotification(s.ctx, {
			userId: s.bob.id,
			workspaceId: s.ws.id,
			taskId: old.task.id,
		});
		await purgeDeletedTasks(s.ctx, 30 * DAY);
		expect(await s.ctx.db.select().from(notifications)).toEqual([]);
		const [kept] = await s.ctx.db
			.select()
			.from(tasks)
			.where(eq(tasks.id, child.id));
		expect(kept?.parentId).toBeNull();
	});

	it("does not purge a task that was restored in the meantime", async () => {
		const s = await setup();
		const old = await s.deletedTask("Old", 40 * DAY);
		await s.ctx.db
			.update(tasks)
			.set({ deletedAt: null })
			.where(eq(tasks.id, old.task.id));
		// Concurrent purge and restore: whichever the write queue runs first, a
		// restored task is never purged and its file stays.
		const out = await purgeDeletedTasks(s.ctx, 30 * DAY);
		expect(out).toEqual({ tasks: 0, files: 0 });
		expect(await s.ctx.db.select().from(tasks)).toHaveLength(1);
		expect(await s.ctx.files.get(old.key)).not.toBeNull();
	});

	it("deletes the files after the commit, and logs a file that fails to go", async () => {
		const s = await setup();
		const old = await s.deletedTask("Old", 40 * DAY);
		const seenRows: number[] = [];
		const ctx = {
			...s.ctx,
			files: {
				...s.ctx.files,
				delete: async (key: string) => {
					seenRows.push((await s.ctx.db.select().from(tasks)).length);
					throw new Error(`boom ${key}`);
				},
			},
		};
		const out = await purgeDeletedTasks(ctx, 30 * DAY);
		expect(seenRows).toEqual([0]);
		expect(out).toEqual({ tasks: 1, files: 0 });
		expect(s.ctx.warnings.join("\n")).toContain(old.key);
		// The file stays for the orphan sweep.
		expect(await s.ctx.files.get(old.key)).not.toBeNull();
	});

	it("rejects an age that is not a non-negative number", async () => {
		const s = await setup();
		await expect(purgeDeletedTasks(s.ctx, -1)).rejects.toMatchObject({
			code: "validation",
		});
	});
});

describe("purgeOrphanFiles", () => {
	it("keeps a 2 h old orphan and a referenced file, removes a 2 day old orphan", async () => {
		const s = await setup();
		const kept = await s.deletedTask("With a file", null);
		const old = crypto.randomUUID();
		await s.ctx.files.put(old, new Uint8Array([9]));
		s.ctx.advance(2 * DAY - 2 * HOUR);
		const fresh = crypto.randomUUID();
		await s.ctx.files.put(fresh, new Uint8Array([9]));
		s.ctx.advance(2 * HOUR);

		expect(await purgeOrphanFiles(s.ctx)).toBe(1);
		expect(await s.ctx.files.get(old)).toBeNull();
		expect(await s.ctx.files.get(fresh)).not.toBeNull();
		expect(await s.ctx.files.get(kept.key)).not.toBeNull();
	});

	it("only touches keys of the attachment shape", async () => {
		const s = await setup();
		// Stores refuse keys like these, so a store that lists them is simulated.
		const foreign = ["not-a-uuid", `${crypto.randomUUID()}.1.tmp`];
		const deleted: string[] = [];
		const ctx = {
			...s.ctx,
			files: {
				...s.ctx.files,
				list: async function* () {
					for (const key of foreign) yield { key, modifiedAt: 0 };
				},
				delete: async (key: string) => {
					deleted.push(key);
				},
			},
		};
		s.ctx.advance(3 * DAY);
		expect(await purgeOrphanFiles(ctx)).toBe(0);
		expect(deleted).toEqual([]);
	});

	it("never touches an extension's files (ext/<id>/…), however old", async () => {
		const s = await setup();
		const own = `ext/sample/${crypto.randomUUID()}`;
		const orphan = crypto.randomUUID();
		await s.ctx.files.put(own, new Uint8Array([1]));
		await s.ctx.files.put(orphan, new Uint8Array([1]));
		s.ctx.advance(30 * DAY);
		expect(await purgeOrphanFiles(s.ctx)).toBe(1);
		expect(await s.ctx.files.get(own)).not.toBeNull();
		expect(await s.ctx.files.get(orphan)).toBeNull();
	});

	it("keeps going when one delete fails", async () => {
		const s = await setup();
		const a = crypto.randomUUID();
		const b = crypto.randomUUID();
		await s.ctx.files.put(a, new Uint8Array([1]));
		await s.ctx.files.put(b, new Uint8Array([1]));
		s.ctx.advance(3 * DAY);
		const ctx = {
			...s.ctx,
			files: {
				...s.ctx.files,
				delete: async (key: string) => {
					if (key === a) throw new Error("boom");
					await s.ctx.files.delete(key);
				},
			},
		};
		expect(await purgeOrphanFiles(ctx)).toBe(1);
		expect(await s.ctx.files.get(b)).toBeNull();
		expect(s.ctx.warnings.join("\n")).toContain(a);
	});

	it("refuses, warning once, while the database is empty and the store has files (another installation's)", async () => {
		// A data directory reused with a new, empty database: nothing in it
		// points to the files, and that does not make them orphans.
		const ctx = await createTestCtx();
		const old = crypto.randomUUID();
		await ctx.files.put(old, new Uint8Array([9]));
		ctx.advance(3 * DAY);
		expect(await purgeOrphanFiles(ctx)).toBe(0);
		expect(await purgeOrphanFiles(ctx)).toBe(0);
		expect(await ctx.files.get(old)).not.toBeNull();
		const said = ctx.warnings.filter((w) => w.includes("orphan files"));
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(/is empty/);
		// Once someone uses the installation, the sweep runs as always.
		await seedUser(ctx);
		expect(await purgeOrphanFiles(ctx)).toBe(1);
		expect(await ctx.files.get(old)).toBeNull();
	});

	it("an empty database with an empty store says nothing", async () => {
		const ctx = await createTestCtx();
		expect(await purgeOrphanFiles(ctx)).toBe(0);
		expect(ctx.warnings).toEqual([]);
	});
});

describe("hasStoredFiles", () => {
	it("asks the store for one page only (an S3 bucket is never walked)", async () => {
		const ctx = await createTestCtx();
		const asked: unknown[] = [];
		const store = {
			...ctx.files,
			list: (prefix: string, opts?: { onePage?: boolean }) => {
				asked.push(opts);
				return ctx.files.list(prefix);
			},
		};
		expect(await hasStoredFiles({ files: store })).toBe(false);
		expect(asked).toEqual([{ onePage: true }]);
	});

	it("is true as soon as the store has one file of the attachment shape, of any age", async () => {
		const ctx = await createTestCtx();
		expect(await hasStoredFiles(ctx)).toBe(false);
		await ctx.files.put(crypto.randomUUID(), new Uint8Array([1]));
		expect(await hasStoredFiles(ctx)).toBe(true);
	});
});

const PNG = pngImage();

describe("brand assets and the sweeps", () => {
	it("purgeOrphanFiles keeps the file of a logo in use and of one not yet saved, removes a stray one", async () => {
		const s = await setup();
		const admin = as(s.ana.id);
		const inUse = await addBrandAsset(s.ctx, admin, { workspaceId: null }, PNG);
		await updateInstanceAppearance(s.ctx, admin, { logoLightId: inUse.id });
		const unused = await addBrandAsset(
			s.ctx,
			admin,
			{ workspaceId: null },
			PNG,
		);
		const stray = crypto.randomUUID();
		await s.ctx.files.put(stray, PNG);
		const keyOf = async (id: string) => {
			const [row] = await s.ctx.db
				.select()
				.from(brandAssets)
				.where(eq(brandAssets.id, id));
			return row?.storageKey ?? "";
		};
		const inUseKey = await keyOf(inUse.id);
		const unusedKey = await keyOf(unused.id);
		s.ctx.advance(3 * DAY);

		expect(await purgeOrphanFiles(s.ctx)).toBe(1);
		expect(await s.ctx.files.get(stray)).toBeNull();
		// Referenced by a brand_assets row, even though no appearance points to it.
		expect(await s.ctx.files.get(inUseKey)).not.toBeNull();
		expect(await s.ctx.files.get(unusedKey)).not.toBeNull();
	});

	it("purgeUnusedBrandAssets removes a 25 h old unused logo (row and file) and keeps the used and the young ones", async () => {
		const s = await setup();
		const admin = as(s.ana.id);
		const one = async (workspaceId: string | null) =>
			addBrandAsset(s.ctx, admin, { workspaceId }, PNG);
		const instanceUsed = await one(null);
		const workspaceUsed = await one(s.ws.id);
		await one(null);
		await one(s.ws.id);
		await updateInstanceAppearance(s.ctx, admin, {
			logoDarkId: instanceUsed.id,
		});
		await updateWorkspaceAppearance(s.ctx, admin, s.ws.id, {
			logoLightId: workspaceUsed.id,
		});
		s.ctx.advance(25 * HOUR);
		const young = await one(null);
		const files = s.ctx.storedFiles.size;

		expect(await purgeUnusedBrandAssets(s.ctx)).toBe(2);
		const left = (await s.ctx.db.select().from(brandAssets)).map((r) => r.id);
		expect(left.sort()).toEqual(
			[instanceUsed.id, workspaceUsed.id, young.id].sort(),
		);
		expect(s.ctx.storedFiles.size).toBe(files - 2);
		expect(await purgeUnusedBrandAssets(s.ctx)).toBe(0);
	});

	it("a logo replaced yesterday goes away, the one that replaced it stays", async () => {
		const s = await setup();
		const admin = as(s.ana.id);
		const first = await addBrandAsset(s.ctx, admin, { workspaceId: null }, PNG);
		await updateInstanceAppearance(s.ctx, admin, { logoLightId: first.id });
		const second = await addBrandAsset(
			s.ctx,
			admin,
			{ workspaceId: null },
			PNG,
		);
		await updateInstanceAppearance(s.ctx, admin, { logoLightId: second.id });
		s.ctx.advance(25 * HOUR);
		expect(await purgeUnusedBrandAssets(s.ctx)).toBe(1);
		expect(
			(await s.ctx.db.select().from(brandAssets)).map((r) => r.id),
		).toEqual([second.id]);
	});

	it("the sign-in image in use stays; the one it replaced goes after 24 h", async () => {
		const s = await setup();
		const admin = as(s.ana.id);
		const first = await addBrandAsset(
			s.ctx,
			admin,
			{ workspaceId: null },
			PNG,
			"login",
		);
		await updateInstanceAppearance(s.ctx, admin, { loginImageId: first.id });
		const second = await addBrandAsset(
			s.ctx,
			admin,
			{ workspaceId: null },
			PNG,
			"login",
		);
		await updateInstanceAppearance(s.ctx, admin, { loginImageId: second.id });
		s.ctx.advance(23 * HOUR);
		expect(await purgeUnusedBrandAssets(s.ctx)).toBe(0);
		s.ctx.advance(2 * HOUR);
		const files = s.ctx.storedFiles.size;
		expect(await purgeUnusedBrandAssets(s.ctx)).toBe(1);
		expect(
			(await s.ctx.db.select().from(brandAssets)).map((r) => r.id),
		).toEqual([second.id]);
		expect(s.ctx.storedFiles.size).toBe(files - 1);
		expect(await getBrandAsset(s.ctx, second.id)).not.toBeNull();
	});

	it("an asset referenced only as loadingAnimationId is not swept", async () => {
		const s = await setup();
		const admin = as(s.ana.id);
		const ofInstallation = await addBrandAsset(
			s.ctx,
			admin,
			{ workspaceId: null },
			gifImage(),
			"loading",
		);
		await updateInstanceAppearance(s.ctx, admin, {
			loadingAnimationId: ofInstallation.id,
		});
		const ofSpace = await addBrandAsset(
			s.ctx,
			admin,
			{ workspaceId: s.ws.id },
			gifImage(),
			"loading",
		);
		await updateWorkspaceAppearance(s.ctx, admin, s.ws.id, {
			loadingAnimationId: ofSpace.id,
		});
		const unused = await addBrandAsset(
			s.ctx,
			admin,
			{ workspaceId: null },
			gifImage(),
			"loading",
		);
		s.ctx.advance(25 * HOUR);
		expect(await purgeUnusedBrandAssets(s.ctx)).toBe(1);
		const left = (await s.ctx.db.select().from(brandAssets)).map((r) => r.id);
		expect(left.sort()).toEqual([ofInstallation.id, ofSpace.id].sort());
		expect(left).not.toContain(unused.id);
	});

	it("keeps going when a file cannot be deleted", async () => {
		const s = await setup();
		const admin = as(s.ana.id);
		await addBrandAsset(s.ctx, admin, { workspaceId: null }, PNG);
		s.ctx.advance(25 * HOUR);
		const ctx = {
			...s.ctx,
			files: {
				...s.ctx.files,
				delete: async () => {
					throw new Error("boom");
				},
			},
		};
		expect(await purgeUnusedBrandAssets(ctx)).toBe(1);
		expect(await s.ctx.db.select().from(brandAssets)).toEqual([]);
		expect(s.ctx.warnings.join("\n")).toContain("boom");
	});
});

describe("purgeExpired", () => {
	it("removes expired sessions, reset links and open invitations, never accepted ones", async () => {
		const s = await setup();
		const now = s.ctx.now();
		const session = (n: number, expiresAt: number) =>
			s.ctx.db.insert(sessions).values({
				id: `s${n}`,
				tokenHash: `h${n}`,
				userId: s.bob.id,
				createdAt: now - 10 * DAY,
				expiresAt,
				lastSeenAt: now - 10 * DAY,
				userAgent: null,
			});
		await session(1, now - 1);
		await session(2, now + DAY);
		const reset = (n: number, expiresAt: number) =>
			s.ctx.db.insert(passwordResets).values({
				id: `r${n}`,
				userId: s.bob.id,
				tokenHash: `rh${n}`,
				createdAt: now - DAY,
				expiresAt,
				usedAt: null,
				verifiesEmail: false,
			});
		await reset(1, now - 1);
		await reset(2, now + HOUR);
		const base = { workspaceId: s.ws.id, createdBy: s.ana.id };
		await seedInvitation(s.ctx, {
			...base,
			token: "t1",
			expiresAt: now - 1,
		});
		await seedInvitation(s.ctx, {
			...base,
			token: "t2",
			expiresAt: now - 1,
			acceptedAt: now - 2 * DAY,
			acceptedBy: s.bob.id,
		});
		await seedInvitation(s.ctx, { ...base, token: "t3", expiresAt: now + DAY });

		expect(await purgeExpired(s.ctx)).toEqual({
			sessions: 1,
			passwordResets: 1,
			invitations: 1,
			emailVerifications: 0,
			unsubscribeTokens: 0,
			githubDeliveries: 0,
		});
		// (setup also left Ana's own live session.)
		expect(
			(await s.ctx.db.select().from(sessions))
				.map((r) => r.id)
				.filter((id) => id.startsWith("s") && id.length === 2),
		).toEqual(["s2"]);
		expect(
			(await s.ctx.db.select().from(passwordResets)).map((r) => r.id),
		).toEqual(["r2"]);
		const left = await s.ctx.db.select().from(invitations);
		expect(left.map((i) => i.acceptedAt !== null).sort()).toEqual([
			false,
			true,
		]);
	});
});
