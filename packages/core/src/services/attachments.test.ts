import { ATTACHMENT_MAX_BYTES, attachmentUrl } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { attachments, projectMembers, taskEvents } from "../db/schema";
import { seedMembership, seedTask, seedUser } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	addAttachment,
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

	it("rejects empty and oversize data as validation", async () => {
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
		expect(big?.code).toBe("validation");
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
		expect((await make("   ", "text/plain")).name).toBe("archivo");
		expect((await make("x".repeat(400), "text/plain")).name).toHaveLength(255);
	});

	it("removes the file when the task is deleted between the check and the write", async () => {
		const { ctx, ana, task } = await setup();
		const put = ctx.files.put.bind(ctx.files);
		ctx.files.put = async (key, data) => {
			await deleteTask(ctx, as(ana.id), task.id);
			await put(key, data);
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
		const put = ctx.files.put.bind(ctx.files);
		ctx.files.put = async (key, data) => {
			await deleteTask(ctx, as(ana.id), task.id);
			await put(key, data);
		};
		ctx.files.delete = async () => {
			throw new Error("disk gone");
		};
		const err = await rejection(
			addAttachment(ctx, as(ana.id), task.id, TEXT, bytes(1)),
		);
		expect(err?.code).toBe("not_found");
	});
});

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
		expect(Array.from(got.data)).toEqual([9, 8, 7]);
		const denied = await rejection(getAttachmentContent(ctx, as(bob.id), a.id));
		expect(denied).toMatchObject({
			code: "not_found",
			message: "No encontramos ese adjunto",
		});
		const missing = await rejection(
			getAttachmentContent(ctx, as(ana.id), "nope"),
		);
		expect(missing?.message).toBe("No encontramos ese adjunto");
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
