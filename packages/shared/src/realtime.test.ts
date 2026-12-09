import { describe, expect, it, vi } from "vitest";
import * as limits from "./realtimeLimits";
import {
	ListNotificationsQuery,
	MarkNotificationsInput,
	NotificationDTO,
	NotificationPageDTO,
} from "./schemas/notification";
import {
	ClientMessage,
	LiveEvent,
	parseServerMessage,
	ServerMessage,
} from "./schemas/realtime";

const task = {
	type: "task",
	op: "moved",
	workspaceId: "w1",
	projectId: "p1",
	taskId: "t1",
	ref: "PUL-12",
	actorId: "u1",
	at: 1,
};

describe("limits", () => {
	it("are plain numbers and the module does not import zod", () => {
		expect(limits.MAX_CONNECTIONS_PER_USER).toBe(10);
		expect(limits.MAX_CLIENT_MESSAGE_BYTES).toBe(4096);
		expect(limits.MAX_FRAME_BYTES).toBe(65_536);
		expect(limits.CLIENT_MESSAGES_PER_10S).toBe(20);
		expect(limits.HEARTBEAT_MS).toBe(30_000);
		expect(limits.DEAD_AFTER_MS).toBe(60_000);
		expect(limits.REVALIDATE_MS).toBe(60_000);
		expect(limits.MAX_OUTBOX_BYTES).toBe(262_144);
		expect(limits.PRESENCE_TTL_MS).toBe(60_000);
		expect(limits.PROTOCOL_VERSION).toBe(1);
		expect(limits.MAX_PRESENCE_SCOPES).toBe(4);
		expect(limits.NOTIFICATION_KINDS).toEqual([
			"mention",
			"assigned",
			"comment",
			"status",
			"created",
		]);
		for (const value of Object.values(limits).filter(
			(v) => !Array.isArray(v),
		)) {
			expect(typeof value).toBe("number");
		}
	});
});

describe("realtimeLimits module", () => {
	it("loads without zod (or anything else) being imported", async () => {
		vi.resetModules();
		vi.doMock("zod", () => {
			throw new Error("zod must not be imported by realtimeLimits");
		});
		try {
			const fresh = await import("./realtimeLimits");
			expect(fresh.HEARTBEAT_MS).toBe(30_000);
		} finally {
			vi.doUnmock("zod");
			vi.resetModules();
		}
	});
});

describe("ClientMessage", () => {
	it("accepts the three messages", () => {
		expect(
			ClientMessage.safeParse({ kind: "watch", workspaceId: "w1" }).success,
		).toBe(true);
		expect(ClientMessage.safeParse({ kind: "pong" }).success).toBe(true);
		expect(
			ClientMessage.safeParse({
				kind: "here",
				scopes: [{ projectId: "p1" }, { taskId: "t1" }],
			}).success,
		).toBe(true);
		expect(ClientMessage.safeParse({ kind: "here", scopes: [] }).success).toBe(
			true,
		);
	});
	it("rejects unknown kinds, extra keys, wrong shapes and too many scopes", () => {
		expect(ClientMessage.safeParse({ kind: "subscribe" }).success).toBe(false);
		expect(ClientMessage.safeParse({}).success).toBe(false);
		expect(ClientMessage.safeParse("pong").success).toBe(false);
		expect(ClientMessage.safeParse({ kind: "pong", extra: 1 }).success).toBe(
			false,
		);
		expect(
			ClientMessage.safeParse({ kind: "watch", workspaceId: "w1", x: 1 })
				.success,
		).toBe(false);
		expect(ClientMessage.safeParse({ kind: "watch" }).success).toBe(false);
		expect(
			ClientMessage.safeParse({ kind: "watch", workspaceId: "" }).success,
		).toBe(false);
		const five = Array.from({ length: 5 }, (_, i) => ({ projectId: `p${i}` }));
		expect(
			ClientMessage.safeParse({ kind: "here", scopes: five }).success,
		).toBe(false);
		expect(
			ClientMessage.safeParse({ kind: "here", scopes: five.slice(0, 4) })
				.success,
		).toBe(true);
		expect(
			ClientMessage.safeParse({
				kind: "here",
				scopes: [{ projectId: "p", taskId: "t" }],
			}).success,
		).toBe(false);
		expect(
			ClientMessage.safeParse({ kind: "here", scopes: [{}] }).success,
		).toBe(false);
		expect(
			ClientMessage.safeParse({
				kind: "here",
				scopes: [{ projectId: "p", x: 1 }],
			}).success,
		).toBe(false);
		expect(
			ClientMessage.safeParse({ kind: "watch", workspaceId: "x".repeat(200) })
				.success,
		).toBe(false);
	});
});

describe("LiveEvent", () => {
	it("accepts every variant", () => {
		const ok: unknown[] = [
			task,
			{ ...task, actorId: null },
			{
				type: "comments",
				workspaceId: "w",
				projectId: "p",
				taskId: "t",
				ref: "PUL-1",
				actorId: "u",
				at: 1,
			},
			{
				type: "project",
				op: "access",
				workspaceId: "w",
				projectId: "p",
				actorId: "u",
				at: 1,
			},
			{ type: "labels", workspaceId: "w", actorId: "u", at: 1 },
			{ type: "views", workspaceId: "w", actorId: "u", at: 1, projectId: null },
			{
				type: "members",
				workspaceId: "w",
				actorId: null,
				at: 1,
				projectId: "p",
			},
			{ type: "notification", workspaceId: "w", unread: 3 },
			{ type: "mcp", workspaceId: "w", at: 5 },
			{ type: "me", workspaceId: "w", at: 5 },
			{
				type: "subscription",
				workspaceId: "w",
				projectId: "p",
				taskId: "t",
				at: 5,
			},
			{
				type: "subscription",
				workspaceId: "w",
				projectId: "p",
				taskId: null,
				at: 5,
			},
			{ type: "theme", workspaceId: "w", version: 4, at: 5 },
			{
				type: "presence",
				scope: { projectId: "p" },
				people: [{ userId: "u", since: 1 }],
			},
			{ type: "presence", scope: { taskId: "t" }, people: [] },
		];
		for (const e of ok) {
			const r = LiveEvent.safeParse(e);
			expect(r.success, JSON.stringify(e)).toBe(true);
		}
	});
	it("keeps the type of grouped variants", () => {
		const r = LiveEvent.parse({
			type: "views",
			workspaceId: "w",
			actorId: "u",
			at: 1,
		});
		expect(r.type).toBe("views");
	});
	it("rejects a task event without ref and other malformed events", () => {
		const { ref: _ref, ...noRef } = task;
		expect(LiveEvent.safeParse(noRef).success).toBe(false);
		expect(LiveEvent.safeParse({ ...task, op: "exploded" }).success).toBe(
			false,
		);
		expect(LiveEvent.safeParse({ ...task, at: "now" }).success).toBe(false);
		expect(
			LiveEvent.safeParse({
				type: "notification",
				workspaceId: "w",
				unread: -1,
			}).success,
		).toBe(false);
		expect(LiveEvent.safeParse({ type: "nope" }).success).toBe(false);
	});
	it("never carries content: unknown keys are not passed through", () => {
		const r = LiveEvent.parse({ ...task, title: "secret" });
		expect(r).not.toHaveProperty("title");
	});
});

describe("ServerMessage", () => {
	it("accepts hello with protocol, event, ping and bye", () => {
		expect(
			ServerMessage.safeParse({
				kind: "hello",
				protocol: 1,
				connId: "c",
				serverTime: 1,
			}).success,
		).toBe(true);
		expect(
			ServerMessage.safeParse({ kind: "event", event: task }).success,
		).toBe(true);
		expect(ServerMessage.safeParse({ kind: "ping" }).success).toBe(true);
		for (const reason of [
			"session",
			"access",
			"limit",
			"overflow",
			"shutdown",
			"token",
		]) {
			expect(ServerMessage.safeParse({ kind: "bye", reason }).success).toBe(
				true,
			);
		}
		expect(
			ServerMessage.safeParse({ kind: "bye", reason: "boredom" }).success,
		).toBe(false);
		expect(
			ServerMessage.safeParse({ kind: "hello", connId: "c", serverTime: 1 })
				.success,
		).toBe(false);
	});
});

describe("watching acknowledgement", () => {
	it("is a server message with the workspace id", () => {
		expect(
			ServerMessage.safeParse({ kind: "watching", workspaceId: "w1" }).success,
		).toBe(true);
		expect(ServerMessage.safeParse({ kind: "watching" }).success).toBe(false);
		expect(parseServerMessage({ kind: "watching", workspaceId: "w1" })).toEqual(
			{
				kind: "watching",
				workspaceId: "w1",
			},
		);
	});
});

describe("parseServerMessage (tolerant)", () => {
	it("parses JSON text and objects of known messages", () => {
		expect(parseServerMessage(JSON.stringify({ kind: "ping" }))).toEqual({
			kind: "ping",
		});
		expect(parseServerMessage({ kind: "event", event: task })).toEqual({
			kind: "event",
			event: task,
		});
	});
	it("ignores (returns null) unknown event types, unknown kinds and garbage, never throws", () => {
		expect(
			parseServerMessage({ kind: "event", event: { type: "sprint", at: 1 } }),
		).toBeNull();
		expect(parseServerMessage({ kind: "teleport" })).toBeNull();
		expect(parseServerMessage("not json{")).toBeNull();
		expect(parseServerMessage(null)).toBeNull();
		expect(parseServerMessage(42)).toBeNull();
		expect(
			parseServerMessage({ kind: "event", event: { ...task, ref: undefined } }),
		).toBeNull();
	});
	it("tolerates fields added by a newer server", () => {
		const m = parseServerMessage({
			kind: "hello",
			protocol: 2,
			connId: "c",
			serverTime: 1,
			features: ["x"],
		});
		expect(m).toEqual({
			kind: "hello",
			protocol: 2,
			connId: "c",
			serverTime: 1,
		});
		const e = parseServerMessage({
			kind: "event",
			event: { ...task, newField: 1 },
		});
		expect(e).toEqual({ kind: "event", event: task });
	});
});

describe("notifications", () => {
	const dto = {
		id: "n1",
		kind: "mention",
		workspaceId: "w",
		task: {
			id: "t",
			ref: "PUL-1",
			title: "Hi",
			statusCategory: null,
			project: {
				id: "p",
				key: "PUL",
				name: "Ocicat",
				color: "blue",
				icon: "box",
			},
		},
		actor: { id: "u", name: "Ana", avatarUrl: null },
		commentId: null,
		createdAt: 1,
		readAt: null,
	};
	it("NotificationDTO allows a null task and null actor", () => {
		const r = NotificationDTO.safeParse(dto);
		expect(r.success, JSON.stringify(r)).toBe(true);
		expect(
			NotificationDTO.safeParse({ ...dto, task: null, actor: null }).success,
		).toBe(true);
		expect(NotificationDTO.safeParse({ ...dto, kind: "poke" }).success).toBe(
			false,
		);
	});
	it("the task of a notice carries done, canceled or null as its status category", () => {
		const withCategory = (statusCategory: unknown) =>
			NotificationDTO.safeParse({
				...dto,
				task: { ...dto.task, statusCategory },
			}).success;
		expect(withCategory("done")).toBe(true);
		expect(withCategory("canceled")).toBe(true);
		expect(withCategory(null)).toBe(true);
		expect(withCategory("started")).toBe(false);
	});
	it("NotificationPageDTO", () => {
		expect(
			NotificationPageDTO.safeParse({
				items: [dto],
				unread: 1,
				nextCursor: null,
			}).success,
		).toBe(true);
	});
	it("ListNotificationsQuery coerces strings and defaults the limit", () => {
		expect(ListNotificationsQuery.parse({})).toEqual({ limit: 30 });
		expect(ListNotificationsQuery.parse({ unread: "1", limit: "50" })).toEqual({
			unread: true,
			limit: 50,
		});
		expect(ListNotificationsQuery.parse({ unread: "true" }).unread).toBe(true);
		expect(ListNotificationsQuery.parse({ unread: "0" }).unread).toBe(false);
		expect(ListNotificationsQuery.parse({ unread: "false" }).unread).toBe(
			false,
		);
		expect(ListNotificationsQuery.parse({ unread: true }).unread).toBe(true);
		expect(ListNotificationsQuery.safeParse({ unread: "maybe" }).success).toBe(
			false,
		);
		expect(ListNotificationsQuery.safeParse({ limit: "0" }).success).toBe(
			false,
		);
		expect(ListNotificationsQuery.safeParse({ limit: "101" }).success).toBe(
			false,
		);
	});
	it("MarkNotificationsInput takes ids (1..100) or all", () => {
		expect(MarkNotificationsInput.safeParse({ ids: ["a"] }).success).toBe(true);
		expect(MarkNotificationsInput.safeParse({ all: true }).success).toBe(true);
		expect(MarkNotificationsInput.safeParse({ ids: [] }).success).toBe(false);
		expect(
			MarkNotificationsInput.safeParse({ ids: Array(101).fill("a") }).success,
		).toBe(false);
		expect(MarkNotificationsInput.safeParse({ all: false }).success).toBe(
			false,
		);
		expect(MarkNotificationsInput.safeParse({}).success).toBe(false);
		expect(
			MarkNotificationsInput.safeParse({ ids: ["a"], all: true }).success,
		).toBe(false);
	});
});

describe("theme event", () => {
	it("parseServerMessage accepts it and drops extra keys", () => {
		const m = parseServerMessage({
			kind: "event",
			event: { type: "theme", workspaceId: "w", version: 2, at: 1, x: 1 },
		});
		expect(m).toEqual({
			kind: "event",
			event: { type: "theme", workspaceId: "w", version: 2, at: 1 },
		});
	});
	it("an event type this client does not know is ignored, not fatal", () => {
		expect(
			parseServerMessage({
				kind: "event",
				event: { type: "zzz", workspaceId: "w", at: 1 },
			}),
		).toBeNull();
	});
});

describe("the ext live event", () => {
	const ext = {
		type: "ext",
		ext: "sample",
		name: "notes",
		workspaceId: "w1",
		projectId: "p1",
		ids: ["n1", "n2"],
		at: 1,
	};

	it("is read by parseServerMessage, with or without a project", () => {
		expect(parseServerMessage({ kind: "event", event: ext })).toEqual({
			kind: "event",
			event: ext,
		});
		const { projectId: _, ...wide } = ext;
		expect(parseServerMessage({ kind: "event", event: wide })).toEqual({
			kind: "event",
			event: wide,
		});
	});

	it.each([
		["without a workspace", { workspaceId: undefined }],
		["with 201 ids", { ids: Array.from({ length: 201 }, (_, i) => `n${i}`) }],
		["with a bad extension id", { ext: "Sample!" }],
		["with an empty name", { name: "" }],
		["without ids", { ids: undefined }],
	])("is ignored %s", (_why, change) => {
		expect(
			parseServerMessage({ kind: "event", event: { ...ext, ...change } }),
		).toBeNull();
	});
});
