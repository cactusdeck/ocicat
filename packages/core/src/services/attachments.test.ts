import {
	ATTACHMENT_MAX_BYTES,
	ATTACHMENT_READ_DEADLINE_MS,
	ATTACHMENTS_MAX_PER_TASK,
	attachmentUrl,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { attachments, projectMembers, taskEvents, users } from "../db/schema";
import { seedMembership, seedTask, seedUser } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	addAttachment,
	addAttachmentStream,
	assertCanAttach,
	deleteAttachment,
	getAttachmentContent,
} from "./attachments";
import { getTaskById } from "./taskReads";
import { deleteTask } from "./tasks";

async function setup(opts: { visibility?: "workspace" | "restricted" } = {}) {
	const s = await setupTasks(opts);
	const task = await seedTask(s.ctx, {
		projectId: s.project.id,
		statusId: s.status("Por hacer").id,
	});
	const guest = await seedUser(s.ctx, { name: "Gina" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guest.id,
		role: "guest",
	});
	await s.ctx.db
		.insert(projectMembers)
		.values({ projectId: s.project.id, userId: guest.id, createdAt: 0 });
	return { ...s, task, guest };
}

const ascii = (s: string) => Array.from(new TextEncoder().encode(s));
const bytes = (...n: number[]) => new Uint8Array(n);
const TEXT = { name: "a.txt", contentType: "text/plain" };

describe("addAttachment", () => {
	it("stores the bytes, lists it in the task detail and writes an event", async () => {
		const { ctx, bob, task } = await setup();
		const a = await addAttachment(
			ctx,
			as(bob.id),
			task.id,
			{ name: "nota.txt", contentType: "text/plain" },
			bytes(1, 2, 3),
		);
		expect(a).toMatchObject({
			taskId: task.id,
			name: "nota.txt",
			contentType: "text/plain",
			size: 3,
			uploadedBy: bob.id,
			url: attachmentUrl(a.id),
		});
		expect(ctx.storedFiles.size).toBe(1);
		const detail = await getTaskById(ctx, as(bob.id), task.id);
		expect(detail.attachments).toEqual([a]);
		const events = await ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.kind, "attachment_added"));
		expect(events).toHaveLength(1);
		expect(JSON.parse(events[0]?.data ?? "{}")).toEqual({
			attachmentId: a.id,
			name: "nota.txt",
		});
	});

	it("stores nothing for a guest or for someone who cannot see the project", async () => {
		const { ctx, guest, task } = await setup();
		const asGuest = await rejection(
			addAttachment(ctx, as(guest.id), task.id, TEXT, bytes(1)),
		);
		expect(asGuest?.code).toBe("forbidden");
		const stranger = await seedUser(ctx, { name: "Zoe" });
		const asStranger = await rejection(
			addAttachment(ctx, as(stranger.id), task.id, TEXT, bytes(1)),
		);
		expect(asStranger?.code).toBe("not_found");
		expect(ctx.storedFiles.size).toBe(0);
	});

	it("rejects empty data as validation and oversize data as too_large", async () => {
		const { ctx, ana, task } = await setup();
		const empty = await rejection(
			addAttachment(ctx, as(ana.id), task.id, TEXT, new Uint8Array(0)),
		);
		expect(empty?.code).toBe("validation");
		const big = await rejection(
			addAttachment(
				ctx,
				as(ana.id),
				task.id,
				TEXT,
				new Uint8Array(ATTACHMENT_MAX_BYTES + 1),
			),
		);
		expect(big?.code).toBe("too_large");
		expect(ctx.storedFiles.size).toBe(0);
	});

	it("normalizes the content type and the name", async () => {
		const { ctx, ana, task } = await setup();
		const make = (name: string, contentType: string) =>
			addAttachment(ctx, as(ana.id), task.id, { name, contentType }, bytes(1));
		expect((await make("a", "Text/HTML; charset=UTF-8")).contentType).toBe(
			"text/html",
		);
		expect((await make("a", "no es un tipo")).contentType).toBe(
			"application/octet-stream",
		);
		expect((await make("a", "")).contentType).toBe("application/octet-stream");
		expect((await make("../../etc/pa\\ss\u0000wd\n", "text/plain")).name).toBe(
			"....etcpasswd",
		);
		expect((await make("photo\u202egpj.exe", "text/plain")).name).toBe(
			"photogpj.exe",
		);
		expect(
			(
				await make(
					"a\u200e\u200f\u202a\u202b\u202c\u202d\u2066\u2067\u2068\u2069b",
					"text/plain",
				)
			).name,
		).toBe("ab");
		expect((await make("   ", "text/plain")).name).toBe("archivo");
		expect((await make("x".repeat(400), "text/plain")).name).toHaveLength(255);
	});

	it("names a file without a name in the uploader's language", async () => {
		const { ctx, ana, task } = await setup();
		await ctx.db
			.update(users)
			.set({ locale: "en" })
			.where(eq(users.id, ana.id));
		const meta = { name: " ", contentType: "text/plain" };
		const added = await addAttachment(ctx, as(ana.id), task.id, meta, bytes(1));
		expect(added.name).toBe("file");
	});

	it("removes the file when the task is deleted between the check and the write", async () => {
		const { ctx, ana, task } = await setup();
		const putStream = ctx.files.putStream.bind(ctx.files);
		ctx.files.putStream = async (key, b, opts) => {
			await deleteTask(ctx, as(ana.id), task.id);
			return putStream(key, b, opts);
		};
		const err = await rejection(
			addAttachment(ctx, as(ana.id), task.id, TEXT, bytes(1)),
		);
		expect(err?.code).toBe("not_found");
		expect(ctx.storedFiles.size).toBe(0);
		expect(await ctx.db.select().from(attachments)).toHaveLength(0);
	});

	it("still reports the real error when cleaning the file also fails", async () => {
		const { ctx, ana, task } = await setup();
		const putStream = ctx.files.putStream.bind(ctx.files);
		ctx.files.putStream = async (key, b, opts) => {
			await deleteTask(ctx, as(ana.id), task.id);
			return putStream(key, b, opts);
		};
		ctx.files.delete = async () => {
			throw new Error("disk gone");
		};
		const err = await rejection(
			addAttachment(ctx, as(ana.id), task.id, TEXT, bytes(1)),
		);
		expect(err?.code).toBe("not_found");
		expect(ctx.warnings).toHaveLength(1);
		expect(ctx.warnings[0]).toMatch(/disk gone/);
	});
});

/** A body in `parts`, one per pull; says whether it was read or cancelled. */
function body(...parts: Uint8Array[]) {
	let pulled = 0;
	let cancelled = false;
	const stream = new ReadableStream<Uint8Array>(
		{
			pull(c) {
				pulled++;
				const next = parts.shift();
				if (next) c.enqueue(next);
				else c.close();
			},
			cancel() {
				cancelled = true;
			},
		},
		{ highWaterMark: 0 },
	);
	return {
		stream,
		get pulled() {
			return pulled;
		},
		get cancelled() {
			return cancelled;
		},
	};
}

describe("addAttachmentStream", () => {
	const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

	it("stores the body as it arrives, with its size and an event, deciding the image type from the first bytes", async () => {
		const { ctx, bob, task } = await setup();
		const b = body(
			bytes(...PNG.slice(0, 3)),
			bytes(...PNG.slice(3)),
			bytes(0, 0),
		);
		const a = await addAttachmentStream(
			ctx,
			as(bob.id),
			task.id,
			{ name: "foto.png", contentType: "image/png" },
			b.stream,
		);
		expect(a).toMatchObject({
			taskId: task.id,
			name: "foto.png",
			contentType: "image/png",
			size: PNG.length + 2,
			uploadedBy: bob.id,
		});
		expect([...ctx.storedFiles.values()].map((d) => Array.from(d))).toEqual([
			[...PNG, 0, 0],
		]);
		const events = await ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.kind, "attachment_added"));
		expect(events).toHaveLength(1);
	});

	it("never upgrades a type the first bytes do not prove", async () => {
		const { ctx, bob, task } = await setup();
		const a = await addAttachmentStream(
			ctx,
			as(bob.id),
			task.id,
			{ name: "x.png", contentType: "image/png" },
			body(new Uint8Array(ascii("<svg onload=alert(1)/>"))).stream,
		);
		expect(a.contentType).toBe("application/octet-stream");
	});

	it("does not read the body of someone who may not attach, and cancels it", async () => {
		const { ctx, guest, task } = await setup();
		const b = body(bytes(1));
		const err = await rejection(
			addAttachmentStream(ctx, as(guest.id), task.id, TEXT, b.stream),
		);
		expect(err?.code).toBe("forbidden");
		expect(b.pulled).toBe(0);
		expect(b.cancelled).toBe(true);
		expect(ctx.storedFiles.size).toBe(0);
	});

	it("passes the attachment limits to the store", async () => {
		const { ctx, ana, task } = await setup();
		const seen: unknown[] = [];
		const putStream = ctx.files.putStream.bind(ctx.files);
		ctx.files.putStream = (key, b, opts) => {
			seen.push(opts);
			return putStream(key, b, opts);
		};
		await addAttachmentStream(
			ctx,
			as(ana.id),
			task.id,
			TEXT,
			body(bytes(1)).stream,
		);
		expect(seen).toEqual([
			{
				maxBytes: ATTACHMENT_MAX_BYTES,
				deadlineMs: ATTACHMENT_READ_DEADLINE_MS,
			},
		]);
	});

	it("rejects an empty body as validation and stores nothing", async () => {
		const { ctx, ana, task } = await setup();
		const err = await rejection(
			addAttachmentStream(ctx, as(ana.id), task.id, TEXT, body().stream),
		);
		expect(err?.code).toBe("validation");
		expect(ctx.storedFiles.size).toBe(0);
		expect(await ctx.db.select().from(attachments)).toHaveLength(0);
	});

	it("removes the stored file when the task is deleted while the body arrives", async () => {
		const { ctx, ana, task } = await setup();
		const putStream = ctx.files.putStream.bind(ctx.files);
		ctx.files.putStream = async (key, b, opts) => {
			const got = await putStream(key, b, opts);
			await deleteTask(ctx, as(ana.id), task.id);
			return got;
		};
		const err = await rejection(
			addAttachmentStream(
				ctx,
				as(ana.id),
				task.id,
				TEXT,
				body(bytes(1)).stream,
			),
		);
		expect(err?.code).toBe("not_found");
		expect(ctx.storedFiles.size).toBe(0);
		expect(await ctx.db.select().from(attachments)).toHaveLength(0);
	});
});

async function drain(body: {
	getReader(): {
		read(): Promise<{ done: boolean; value?: Uint8Array }>;
	};
}): Promise<Uint8Array> {
	const reader = body.getReader();
	const parts: number[] = [];
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		parts.push(...(value ?? []));
	}
	return Uint8Array.from(parts);
}

describe("getAttachmentContent", () => {
	it("returns the bytes to a reader and not_found to someone without access", async () => {
		const { ctx, ana, bob, guest, task } = await setup({
			visibility: "restricted",
		});
		const a = await addAttachment(
			ctx,
			as(ana.id),
			task.id,
			{ name: "a.png", contentType: "image/png" },
			bytes(9, 8, 7),
		);
		const got = await getAttachmentContent(ctx, as(guest.id), a.id);
		expect(got.attachment).toEqual(a);
		expect(got.size).toBe(3);
		expect(Array.from(await drain(got.body))).toEqual([9, 8, 7]);
		const denied = await rejection(getAttachmentContent(ctx, as(bob.id), a.id));
		expect(denied).toMatchObject({
			code: "not_found",
			text: { es: "No encontramos ese adjunto" },
		});
		const missing = await rejection(
			getAttachmentContent(ctx, as(ana.id), "nope"),
		);
		expect(missing?.text?.es).toBe("No encontramos ese adjunto");
	});

	it("is not_found once the file is gone or the task is deleted", async () => {
		const { ctx, ana, task } = await setup();
		const a = await addAttachment(ctx, as(ana.id), task.id, TEXT, bytes(1));
		ctx.storedFiles.clear();
		expect(
			(await rejection(getAttachmentContent(ctx, as(ana.id), a.id)))?.code,
		).toBe("not_found");
		await deleteTask(ctx, as(ana.id), task.id);
		expect(
			(await rejection(getAttachmentContent(ctx, as(ana.id), a.id)))?.code,
		).toBe("not_found");
	});
});

describe("deleteAttachment", () => {
	it("removes the row and the file, and records the event", async () => {
		const { ctx, ana, task } = await setup();
		const a = await addAttachment(ctx, as(ana.id), task.id, TEXT, bytes(1));
		await deleteAttachment(ctx, as(ana.id), a.id);
		expect(ctx.storedFiles.size).toBe(0);
		expect((await getTaskById(ctx, as(ana.id), task.id)).attachments).toEqual(
			[],
		);
		const events = await ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.kind, "attachment_removed"));
		expect(JSON.parse(events[0]?.data ?? "{}")).toEqual({
			attachmentId: a.id,
			name: "a.txt",
		});
	});

	it("is forbidden to a guest who can read it and not_found to an outsider", async () => {
		const { ctx, ana, guest, task } = await setup();
		const a = await addAttachment(ctx, as(ana.id), task.id, TEXT, bytes(1));
		expect(
			(await rejection(deleteAttachment(ctx, as(guest.id), a.id)))?.code,
		).toBe("forbidden");
		const stranger = await seedUser(ctx, { name: "Zoe" });
		expect(
			(await rejection(deleteAttachment(ctx, as(stranger.id), a.id)))?.code,
		).toBe("not_found");
		expect(ctx.storedFiles.size).toBe(1);
	});
});

describe("image types are decided by the bytes", () => {
	const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0];
	const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0];
	const GIF = [...ascii("GIF89a"), 0];
	const GIF87 = [...ascii("GIF87a"), 0];
	const WEBP = [...ascii("RIFF"), 1, 0, 0, 0, ...ascii("WEBPVP8 ")];
	const html = Array.from(
		new TextEncoder().encode("<script>alert(1)</script>"),
	);
	const svg = Array.from(new TextEncoder().encode("<svg onload=alert(1)/>"));

	it.each([
		["image/png", PNG],
		["image/jpeg", JPEG],
		["image/gif", GIF],
		["image/gif", GIF87],
		["image/webp", WEBP],
	])("keeps %s when the bytes match", async (type, data) => {
		const { ctx, ana, task } = await setup();
		const a = await addAttachment(
			ctx,
			as(ana.id),
			task.id,
			{ name: "x", contentType: type },
			new Uint8Array(data),
		);
		expect(a.contentType).toBe(type);
	});

	it.each([
		["image/png", html],
		["image/png", svg],
		["image/jpeg", PNG],
		["image/webp", [...ascii("RIFF"), 1, 0, 0, 0, ...ascii("WAVEfmt ")]],
		["image/png", [0x89, 0x50]],
	])(
		"stores %s as octet-stream when the bytes do not match",
		async (type, data) => {
			const { ctx, ana, task } = await setup();
			const a = await addAttachment(
				ctx,
				as(ana.id),
				task.id,
				{ name: "x", contentType: type },
				new Uint8Array(data),
			);
			expect(a.contentType).toBe("application/octet-stream");
		},
	);

	it("never upgrades a real PNG sent as octet-stream", async () => {
		const { ctx, ana, task } = await setup();
		const a = await addAttachment(
			ctx,
			as(ana.id),
			task.id,
			{ name: "x.png", contentType: "application/octet-stream" },
			new Uint8Array(PNG),
		);
		expect(a.contentType).toBe("application/octet-stream");
	});
});

describe("attachment quota and access pre-check", () => {
	it("allows ATTACHMENTS_MAX_PER_TASK and refuses the next with details.limit", async () => {
		const { ctx, ana, task } = await setup();
		const now = ctx.now();
		await ctx.db.insert(attachments).values(
			Array.from({ length: ATTACHMENTS_MAX_PER_TASK }, (_, i) => ({
				id: `a${i}`,
				taskId: task.id,
				uploadedBy: ana.id,
				name: "x",
				contentType: "text/plain",
				size: 1,
				storageKey: `k${i}`,
				createdAt: now,
			})),
		);
		// Refused at the door too, before any body is read.
		expect(
			await rejection(assertCanAttach(ctx, as(ana.id), task.id)),
		).toMatchObject({
			code: "validation",
			details: { limit: ATTACHMENTS_MAX_PER_TASK },
		});
		const err = await rejection(
			addAttachment(ctx, as(ana.id), task.id, TEXT, bytes(1)),
		);
		expect(err).toMatchObject({
			code: "validation",
			details: { limit: ATTACHMENTS_MAX_PER_TASK },
		});
		expect(ctx.storedFiles.size).toBe(0);
		await deleteAttachment(ctx, as(ana.id), "a0");
		await addAttachment(ctx, as(ana.id), task.id, TEXT, bytes(1));
	});

	it("assertCanAttach: ok for a writer, forbidden for a guest, not_found for an outsider", async () => {
		const { ctx, ana, guest, task } = await setup();
		await assertCanAttach(ctx, as(ana.id), task.id);
		expect(
			(await rejection(assertCanAttach(ctx, as(guest.id), task.id)))?.code,
		).toBe("forbidden");
		const stranger = await seedUser(ctx, { name: "Zoe" });
		expect(
			(await rejection(assertCanAttach(ctx, as(stranger.id), task.id)))?.code,
		).toBe("not_found");
	});

	it("warns when removing the file after a delete fails", async () => {
		const { ctx, ana, task } = await setup();
		const a = await addAttachment(ctx, as(ana.id), task.id, TEXT, bytes(1));
		ctx.files.delete = async () => {
			throw new Error("disk gone");
		};
		await deleteAttachment(ctx, as(ana.id), a.id);
		expect(ctx.warnings).toHaveLength(1);
		expect(ctx.warnings[0]).toMatch(/disk gone/);
	});
});
