import {
	BOARD_BACKGROUND_MAX_BYTES,
	BOARD_BACKGROUND_TYPES,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { boardBackgrounds, projectMembers, projects } from "../db/schema";
import { seedMembership, seedProject, seedUser } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	clearBoardBackground,
	getBoardBackground,
	setBoardBackgroundImage,
} from "./boardBackgrounds";
import { purgeOrphanFiles } from "./maintenance";
import { getProject, updateProject } from "./projects";

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (size = 64) => {
	const data = new Uint8Array(size);
	data.set(PNG_HEAD);
	return data;
};
const ascii = (s: string) => new TextEncoder().encode(s);
const DAY = 24 * 60 * 60 * 1000;

/** A body in one chunk per part. */
function body(...parts: Uint8Array[]) {
	return new ReadableStream<Uint8Array>(
		{
			pull(c) {
				const next = parts.shift();
				if (next) c.enqueue(next);
				else c.close();
			},
		},
		{ highWaterMark: 0 },
	);
}

async function setup() {
	const s = await setupTasks({ visibility: "restricted" });
	const outsider = await seedUser(s.ctx, { name: "Outsider" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: outsider.id,
	});
	const guest = await seedUser(s.ctx, { name: "Gina" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guest.id,
		role: "guest",
	});
	const admin = as(s.ana.id);
	const db_grant = () =>
		s.ctx.db
			.insert(projectMembers)
			.values({ projectId: s.project.id, userId: guest.id, createdAt: 0 });
	const upload = (data: Uint8Array, actor: Actor = admin) =>
		setBoardBackgroundImage(
			s.ctx,
			actor,
			s.project.id,
			{ contentType: "image/png" },
			body(data),
		);
	return { ...s, outsider, guest, admin, upload, db_grant };
}

describe("setBoardBackgroundImage", () => {
	it("stores a valid PNG and the project detail points to a private url", async () => {
		const s = await setup();
		const detail = await s.upload(png());
		expect(detail.background).toMatchObject({ kind: "image" });
		const bg = detail.background;
		if (bg?.kind !== "image") throw new Error("expected an image");
		expect(bg.url).toMatch(
			new RegExp(
				`^/api/v1/projects/${s.project.id}/background\\?v=[0-9a-f-]{36}$`,
			),
		);
		expect(s.ctx.storedFiles.size).toBe(1);
		const [row] = await s.ctx.db.select().from(boardBackgrounds);
		expect(row).toMatchObject({
			projectId: s.project.id,
			contentType: "image/png",
			size: 64,
			createdBy: s.ana.id,
		});
		expect(bg.url.endsWith(`v=${row?.storageKey}`)).toBe(true);
		// The project read shows the same.
		const again = await getProject(s.ctx, s.admin, s.ws.id, s.project.id);
		expect(again.background).toEqual(bg);
	});

	it("exports the limits", () => {
		expect(BOARD_BACKGROUND_MAX_BYTES).toBe(2 * 1024 * 1024);
		expect([...BOARD_BACKGROUND_TYPES]).toEqual([
			"image/png",
			"image/jpeg",
			"image/webp",
		]);
	});

	it("accepts exactly 2 MB and rejects 2 MB + 1 with too_large, keeping nothing", async () => {
		const s = await setup();
		await s.upload(png(BOARD_BACKGROUND_MAX_BYTES));
		await clearBoardBackground(s.ctx, s.admin, s.project.id);
		const err = await rejection(s.upload(png(BOARD_BACKGROUND_MAX_BYTES + 1)));
		expect(err?.code).toBe("too_large");
		expect(s.ctx.storedFiles.size).toBe(0);
		expect(await s.ctx.db.select().from(boardBackgrounds)).toHaveLength(0);
	});

	it("rejects SVG, HTML, GIF and an empty body by their bytes, whatever the name or type", async () => {
		const s = await setup();
		for (const data of [
			ascii('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'),
			ascii("<!doctype html><script>alert(1)</script>"),
			ascii("GIF89a....."),
		]) {
			const err = await rejection(
				setBoardBackgroundImage(
					s.ctx,
					s.admin,
					s.project.id,
					{ name: "background.png", contentType: "image/png" },
					body(data),
				),
			);
			expect(err?.code).toBe("validation");
			expect(err?.details).toMatchObject({ field: "file" });
		}
		const empty = await rejection(s.upload(new Uint8Array(0)));
		expect(empty?.code).toBe("validation");
		expect(s.ctx.storedFiles.size).toBe(0);
		expect(await s.ctx.db.select().from(boardBackgrounds)).toHaveLength(0);
	});

	it("replacing stores the new file, then deletes the old one", async () => {
		const s = await setup();
		await s.upload(png(10));
		const [first] = await s.ctx.db.select().from(boardBackgrounds);
		const events: string[] = [];
		const del = s.ctx.files.delete.bind(s.ctx.files);
		s.ctx.files.delete = async (key) => {
			// At this point the new row must already point to the new key.
			const [now] = await s.ctx.db.select().from(boardBackgrounds);
			events.push(
				`delete ${key === first?.storageKey ? "old" : "new"} rowKey=${now?.storageKey === first?.storageKey ? "old" : "new"}`,
			);
			return del(key);
		};
		await s.upload(png(20));
		const rows = await s.ctx.db.select().from(boardBackgrounds);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.size).toBe(20);
		expect(rows[0]?.storageKey).not.toBe(first?.storageKey);
		expect(events).toEqual(["delete old rowKey=new"]);
		expect(await s.ctx.files.get(first?.storageKey ?? "")).toBeNull();
		expect(s.ctx.storedFiles.size).toBe(1);
	});

	it("a failed replacement keeps the old background and its file", async () => {
		const s = await setup();
		await s.upload(png(10));
		const err = await rejection(s.upload(ascii("<html>")));
		expect(err?.code).toBe("validation");
		const [row] = await s.ctx.db.select().from(boardBackgrounds);
		expect(row?.size).toBe(10);
		expect(s.ctx.storedFiles.size).toBe(1);
	});

	it("removes the new file when the transaction fails", async () => {
		const s = await setup();
		const putStream = s.ctx.files.putStream.bind(s.ctx.files);
		s.ctx.files.putStream = async (key, b, opts) => {
			const r = await putStream(key, b, opts);
			// The project is archived while the bytes arrive.
			await s.ctx.db
				.update(projects)
				.set({ archivedAt: 1 })
				.where(eq(projects.id, s.project.id));
			return r;
		};
		const err = await rejection(s.upload(png()));
		expect(err?.code).toBe("conflict");
		expect(s.ctx.storedFiles.size).toBe(0);
	});

	it("is for project.manage: a member, a guest and a stranger cannot", async () => {
		const s = await setup();
		for (const user of [s.bob, s.guest, s.outsider]) {
			const b = body(png());
			const err = await rejection(
				setBoardBackgroundImage(
					s.ctx,
					as(user.id),
					s.project.id,
					{ contentType: "image/png" },
					b,
				),
			);
			expect(err?.code).toBe("not_found");
		}
		expect(s.ctx.storedFiles.size).toBe(0);
	});

	it("a guest who can read the project but not manage it is forbidden, and can still read the image", async () => {
		const s = await setup();
		await s.db_grant();
		await s.upload(png());
		const err = await rejection(
			setBoardBackgroundImage(
				s.ctx,
				as(s.guest.id),
				s.project.id,
				{ contentType: "image/png" },
				body(png()),
			),
		);
		expect(err?.code).toBe("forbidden");
		expect(
			(
				await rejection(
					clearBoardBackground(s.ctx, as(s.guest.id), s.project.id),
				)
			)?.code,
		).toBe("forbidden");
		expect(s.ctx.storedFiles.size).toBe(1);
		expect(
			(await getBoardBackground(s.ctx, as(s.guest.id), s.project.id)).size,
		).toBe(64);
	});
});

describe("clearBoardBackground", () => {
	it("removes the row, the setting and then the file", async () => {
		const s = await setup();
		await s.upload(png());
		const detail = await clearBoardBackground(s.ctx, s.admin, s.project.id);
		expect(detail.background).toBeNull();
		expect(await s.ctx.db.select().from(boardBackgrounds)).toHaveLength(0);
		expect(s.ctx.storedFiles.size).toBe(0);
	});

	it("is harmless without a background and for a colour", async () => {
		const s = await setup();
		expect(
			(await clearBoardBackground(s.ctx, s.admin, s.project.id)).background,
		).toBeNull();
		await updateProject(s.ctx, s.admin, s.project.id, {
			background: { kind: "color", color: "blue" },
		});
		expect(
			(await clearBoardBackground(s.ctx, s.admin, s.project.id)).background,
		).toBeNull();
	});
});

describe("background colour through updateProject", () => {
	it("sets a palette colour and shows it in the detail", async () => {
		const s = await setup();
		await updateProject(s.ctx, s.admin, s.project.id, {
			background: { kind: "color", color: "blue" },
		});
		const detail = await getProject(s.ctx, s.admin, s.ws.id, s.project.id);
		expect(detail.background).toEqual({ kind: "color", color: "blue" });
	});

	it("rejects a colour outside the palette", async () => {
		const s = await setup();
		const err = await rejection(
			updateProject(s.ctx, s.admin, s.project.id, {
				background: { kind: "color", color: "#ff0000" } as never,
			}),
		);
		expect(err?.code).toBe("validation");
	});

	it("an image cannot be set through updateProject", async () => {
		const s = await setup();
		const err = await rejection(
			updateProject(s.ctx, s.admin, s.project.id, {
				background: { kind: "image", imageId: "x" } as never,
			}),
		);
		expect(err?.code).toBe("validation");
	});

	it("a colour replaces an image and deletes its file; null clears", async () => {
		const s = await setup();
		await s.upload(png());
		await updateProject(s.ctx, s.admin, s.project.id, {
			background: { kind: "color", color: "red" },
		});
		expect(await s.ctx.db.select().from(boardBackgrounds)).toHaveLength(0);
		expect(s.ctx.storedFiles.size).toBe(0);
		await updateProject(s.ctx, s.admin, s.project.id, { background: null });
		const detail = await getProject(s.ctx, s.admin, s.ws.id, s.project.id);
		expect(detail.background).toBeNull();
	});

	it("null removes an image too", async () => {
		const s = await setup();
		await s.upload(png());
		await updateProject(s.ctx, s.admin, s.project.id, { background: null });
		expect(s.ctx.storedFiles.size).toBe(0);
		expect(await s.ctx.db.select().from(boardBackgrounds)).toHaveLength(0);
	});
});

describe("getBoardBackground", () => {
	async function read(s: Awaited<ReturnType<typeof setup>>, actor: Actor) {
		const got = await getBoardBackground(s.ctx, actor, s.project.id);
		const chunks: number[] = [];
		const reader = got.body.getReader();
		for (;;) {
			const r = await reader.read();
			if (r.done) break;
			chunks.push(...(r.value ?? []));
		}
		return { ...got, bytes: chunks };
	}

	it("gives the bytes, size, type and an etag that follows the image id", async () => {
		const s = await setup();
		await s.upload(png(32));
		const [row] = await s.ctx.db.select().from(boardBackgrounds);
		const got = await read(s, s.admin);
		expect(got.bytes).toHaveLength(32);
		expect(got.size).toBe(32);
		expect(got.contentType).toBe("image/png");
		expect(got.etag).toBe(`"${row?.storageKey}"`);
	});

	it("a reader of the project can read it; a read token too; a write token too", async () => {
		const s = await setup();
		await s.upload(png());
		const asToken = (scope: "read" | "write"): Actor => ({
			kind: "user",
			userId: s.ana.id,
			via: "api",
			token: {
				id: "t1",
				workspaceId: s.ws.id,
				scope,
				projectIds: null,
				clientName: null,
			},
		});
		expect((await read(s, asToken("read"))).size).toBe(64);
		expect((await read(s, asToken("write"))).size).toBe(64);
	});

	it("a token limited to another project cannot", async () => {
		const s = await setup();
		await s.upload(png());
		const err = await rejection(
			getBoardBackground(
				s.ctx,
				{
					kind: "user",
					userId: s.ana.id,
					via: "api",
					token: {
						id: "t1",
						workspaceId: s.ws.id,
						scope: "read",
						projectIds: ["other"],
						clientName: null,
					},
				},
				s.project.id,
			),
		);
		expect(err?.code).toBe("not_found");
	});

	it("strangers and members without access get the same not_found as a missing project", async () => {
		const s = await setup();
		await s.upload(png());
		const missing = await rejection(
			getBoardBackground(s.ctx, s.admin, crypto.randomUUID()),
		);
		expect(missing?.code).toBe("not_found");
		for (const user of [s.bob, s.guest, s.outsider]) {
			const err = await rejection(
				getBoardBackground(s.ctx, as(user.id), s.project.id),
			);
			expect(err).toMatchObject({
				code: missing?.code,
				message: missing?.message,
			});
		}
		const nobody = await rejection(
			getBoardBackground(s.ctx, null as never, s.project.id),
		);
		expect(nobody?.code).not.toBe(undefined);
	});

	it("a project without an image is not_found, and a colour is not an image", async () => {
		const s = await setup();
		expect(
			(await rejection(getBoardBackground(s.ctx, s.admin, s.project.id)))?.code,
		).toBe("not_found");
		await updateProject(s.ctx, s.admin, s.project.id, {
			background: { kind: "color", color: "blue" },
		});
		expect(
			(await rejection(getBoardBackground(s.ctx, s.admin, s.project.id)))?.code,
		).toBe("not_found");
	});

	it("an image whose file is gone is not_found", async () => {
		const s = await setup();
		await s.upload(png());
		s.ctx.storedFiles.clear();
		expect(
			(await rejection(getBoardBackground(s.ctx, s.admin, s.project.id)))?.code,
		).toBe("not_found");
	});
});

describe("purgeOrphanFiles and backgrounds", () => {
	it("keeps a background in use and removes an orphan one", async () => {
		const s = await setup();
		await s.upload(png());
		const [row] = await s.ctx.db.select().from(boardBackgrounds);
		const orphan = crypto.randomUUID();
		await s.ctx.files.put(orphan, png());
		s.ctx.advance(3 * DAY);
		expect(await purgeOrphanFiles(s.ctx)).toBe(1);
		expect(await s.ctx.files.get(orphan)).toBeNull();
		expect(await s.ctx.files.get(row?.storageKey ?? "")).not.toBeNull();
	});

	it("removes a file left by a replaced background", async () => {
		const s = await setup();
		await s.upload(png(10));
		const [first] = await s.ctx.db.select().from(boardBackgrounds);
		await s.upload(png(20));
		// Simulate a failed delete of the old file.
		await s.ctx.files.put(first?.storageKey ?? "", png(10));
		s.ctx.advance(3 * DAY);
		expect(await purgeOrphanFiles(s.ctx)).toBe(1);
		expect(await s.ctx.files.get(first?.storageKey ?? "")).toBeNull();
		expect(s.ctx.storedFiles.size).toBe(1);
	});
});

describe("deleting a project", () => {
	it("is covered: the project row cascades to its background row", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTH",
		});
		await s.ctx.db.insert(boardBackgrounds).values({
			projectId: other.project.id,
			storageKey: crypto.randomUUID(),
			contentType: "image/png",
			size: 1,
			createdBy: null,
			createdAt: 0,
		});
		await s.ctx.db.delete(projects).where(eq(projects.id, other.project.id));
		expect(await s.ctx.db.select().from(boardBackgrounds)).toHaveLength(0);
	});
});
