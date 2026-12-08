// The simulations of the demo, on the real app, hub and MCP tools.
import { webhookEventDeliveries } from "@cactusdeck/pulso-core";
import { TEST_EPOCH } from "@cactusdeck/pulso-core/testing";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { scriptBlocker } from "./agent/readiness";
import { runAgent } from "./agent/runAgent";
import { SCRIPT_EN } from "./agent/script.en";
import { SCRIPT_ES } from "./agent/script.es";
import { createCookieJar } from "./cookieJar";
import { openDemoDb } from "./db";
import {
	createDemoApp,
	DEMO_ADDRESS,
	demoLookup,
	NOTHING_SENT,
} from "./demoApp";
import { createEngine } from "./engine";
import { AGENT_PATH, MAIL_PATH, TEAMMATE_PATH } from "./paths";
import { type SnapshotStore, snapshotPersist } from "./persist";
import { AGENT_TOKEN_NAME, type ToolResult } from "./sim/agentSession";
import type { SentMail } from "./sim/mail";
import { makeTestSeed, type TestSeed } from "./testSeed";

const ORIGIN = "https://demo.test";
const noTimers = () => () => {};

let seed: TestSeed;
beforeAll(async () => {
	seed = await makeTestSeed();
});

function memoryStore(): SnapshotStore & { data: Map<string, unknown> } {
	const data = new Map<string, unknown>();
	return {
		data,
		read: async (key) => data.get(key),
		write: async (entries) => {
			for (const [key, value] of entries)
				if (value === undefined) data.delete(key);
				else data.set(key, value);
		},
	};
}

function engineOn(
	options: Partial<Parameters<typeof createEngine>[0]> = {},
	now = () => TEST_EPOCH,
) {
	return createEngine({
		loadSeed: async () => ({
			bytes: seed.bytes,
			meta: { builtAt: seed.builtAt },
		}),
		persist: snapshotPersist(null),
		now,
		publicUrl: ORIGIN,
		schedule: noTimers,
		pause: async () => {},
		log: () => {},
		...options,
	});
}

type Engine = ReturnType<typeof engineOn>;

async function call<T>(
	engine: Engine,
	method: string,
	path: string,
	body?: unknown,
	lang = "en",
): Promise<{ status: number; body: T }> {
	const res = await engine.handle(
		new Request(`${ORIGIN}${path}`, {
			method,
			headers: {
				"content-type": "application/json",
				"accept-language": lang,
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		}),
	);
	const text = await res.text();
	return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

const agentClient = (engine: Engine) => ({
	call: async (tool: string, args: Record<string, unknown>) =>
		(await call<ToolResult>(engine, "POST", AGENT_PATH, { tool, args })).body,
});

type Page = {
	items: { id: string; ref: string; title: string; assigneeIds: string[] }[];
};
const tasksOf = async (engine: Engine) =>
	(await call<Page>(engine, "GET", `/api/v1/projects/${seed.projectId}/tasks`))
		.body.items;

describe("the scripted agent", () => {
	test.each([
		["en", SCRIPT_EN],
		["es", SCRIPT_ES],
	])("the %s script runs on the real tools", async (_lang, script) => {
		const [last] = script.flatMap((step) =>
			step.kind === "call" && step.tool === "create_issue"
				? (step.args.issues as { title: string }[]).slice(-1)
				: [],
		);
		const engine = engineOn();
		const events: { kind: string }[] = [];
		const vars = await runAgent(script, agentClient(engine), {
			vars: { started: "In Progress" },
			onEvent: (event) => events.push(event),
		});
		expect(events).toHaveLength(script.length);
		const made = (await tasksOf(engine)).filter((t) =>
			[vars.ref1, vars.ref2, vars.ref3].includes(t.ref),
		);
		expect(made).toHaveLength(3);
		expect(made.every((t) => t.assigneeIds.length === 1)).toBe(true);
		expect(made.map((t) => t.title)).toContain(last?.title);
		expect(JSON.stringify(events)).not.toContain("{ref");
	});

	test("a refused call stops the script", async () => {
		const engine = engineOn();
		const events: unknown[] = [];
		await expect(
			runAgent(
				[
					{
						kind: "call",
						tool: "move_issue",
						args: { issue: "WEB-999", position: "top" },
					},
					{ kind: "assistant", text: "never said" },
				],
				agentClient(engine),
				{ onEvent: (event) => events.push(event) },
			),
		).rejects.toThrow("move_issue");
		expect(events).toMatchObject([{ kind: "call", ok: false }]);
	});
});

const blocker = async (engine: Engine) =>
	scriptBlocker(
		async <T>(path: string) => (await call<T>(engine, "GET", path)).body,
		seed.projectId,
		[SCRIPT_EN, SCRIPT_ES],
	);

describe("whether the script can run", () => {
	test("a fresh copy can; once it ran, not again", async () => {
		const engine = engineOn();
		expect(await blocker(engine)).toBeNull();
		await runAgent(SCRIPT_EN, agentClient(engine), {
			vars: { started: "In Progress" },
		});
		expect(await blocker(engine)).toBe("ran");
	});

	test("a copy saved weeks ago has no current cycle left", async () => {
		const store = memoryStore();
		const first = engineOn({ persist: snapshotPersist(store) });
		expect(await blocker(first)).toBeNull();
		await first.saved();
		const weeksLater = TEST_EPOCH + 40 * 24 * 60 * 60 * 1000;
		const back = engineOn(
			{ persist: snapshotPersist(store) },
			() => weeksLater,
		);
		expect(await blocker(back)).toBe("old");
	});
});

describe("the agent's token", () => {
	type Token = { name: string; revokedAt: number | null };
	const tokens = async (engine: Engine) => {
		const me = await call<{ workspaces: { workspace: { id: string } }[] }>(
			engine,
			"GET",
			"/api/v1/auth/me",
		);
		const agents = await call<{ id: string }[]>(
			engine,
			"GET",
			`/api/v1/workspaces/${me.body.workspaces[0]?.workspace.id}/agents`,
		);
		return (
			await call<Token[]>(
				engine,
				"GET",
				`/api/v1/agents/${agents.body[0]?.id}/tokens`,
			)
		).body;
	};
	const search = (engine: Engine, run: string) =>
		call<ToolResult>(engine, "POST", AGENT_PATH, {
			tool: "search_issues",
			args: {},
			run,
		});

	test("each run connects anew, with a token named in the person's language", async () => {
		const engine = engineOn();
		await search(engine, "a");
		await search(engine, "a");
		expect(await tokens(engine)).toHaveLength(1);
		await call(engine, "PATCH", "/api/v1/auth/me", { locale: "es" });
		expect((await search(engine, "b")).body.ok).toBe(true);
		const after = await tokens(engine);
		expect(after.filter((t) => t.revokedAt === null)).toMatchObject([
			{ name: AGENT_TOKEN_NAME.es },
		]);
		expect(after).toHaveLength(2);
	});
});

describe("the simulated teammate and mail", () => {
	test("the teammate moves a card, comments, and the mention's mail is listed", async () => {
		const engine = engineOn();
		const done = await call<{ name: string; ref: string; status: string }>(
			engine,
			"POST",
			TEAMMATE_PATH,
			{ projectKey: "WEB" },
		);
		expect(done.status).toBe(200);
		expect(done.body).toMatchObject({ name: "Bruno", ref: "WEB-1" });
		const mail = await call<{ items: SentMail[] }>(engine, "GET", MAIL_PATH);
		expect(mail.body.items).toMatchObject([
			{ email: "ana@example.com", notices: 1 },
		]);
		expect(mail.body.items[0]?.subject).toContain("WEB-1: Launch page");
	});

	test("with nothing left to move the teammate says so instead of failing", async () => {
		const engine = engineOn();
		const act = () =>
			call(engine, "POST", TEAMMATE_PATH, { projectKey: "WEB" });
		await act();
		await act();
		expect(await act()).toEqual({ status: 200, body: null });
	});
});

describe("webhooks", () => {
	test("every host resolves to one fixed address, with no DNS", async () => {
		expect(await demoLookup("hooks.example.com")).toEqual([DEMO_ADDRESS]);
		expect(await demoLookup("anything.invalid")).toEqual([DEMO_ADDRESS]);
	});

	test("one is saved with the real rules, its deliveries stay pending and nothing is posted", async () => {
		const db = await openDemoDb(seed.bytes);
		const post = vi.fn(async () => ({ status: 200 }));
		const app = createDemoApp(db, () => TEST_EPOCH, {
			publicUrl: ORIGIN,
			schedule: noTimers,
			webhookPost: post,
		});
		const jar = createCookieJar(ORIGIN);
		jar.set(app.cookieName, await app.signInOwner());
		const send = async (path: string, body: unknown, lang = "en") => {
			const res = await app.fetch(
				jar.attach(
					new Request(`${ORIGIN}/api/v1${path}`, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							"accept-language": lang,
						},
						body: JSON.stringify(body),
					}),
				),
			);
			return { status: res.status, body: (await res.json()) as never };
		};
		const me = await app.fetch(
			jar.attach(new Request(`${ORIGIN}/api/v1/auth/me`)),
		);
		const ws = (
			(await me.json()) as { workspaces: { workspace: { id: string } }[] }
		).workspaces[0]?.workspace.id;

		const plain = await send(`/workspaces/${ws}/webhooks`, {
			url: "http://hooks.example.com/demo",
			events: ["task.created"],
		});
		expect(plain.status).toBe(422);

		const made = await send(`/workspaces/${ws}/webhooks`, {
			url: "https://hooks.example.com/demo",
			events: ["task.created"],
		});
		expect(made.status).toBe(201);
		const { webhook } = made.body as { webhook: { id: string } };
		// A local-network address by name, as on a real server.
		const local = await send(`/workspaces/${ws}/webhooks`, {
			url: "http://printer.lan/hook",
			events: ["task.deleted"],
			allowPrivate: true,
		});
		expect(local.status).toBe(201);
		await send("/tasks", { projectId: seed.projectId, title: "Hooked" });
		const [delivery] = await db.drizzle.select().from(webhookEventDeliveries);
		expect(delivery).toBeDefined();

		for (const path of [
			`/webhooks/${webhook.id}/ping`,
			`/webhook-deliveries/${delivery?.id}/redeliver`,
		])
			for (const lang of ["es", "en"] as const) {
				const refused = await send(path, {}, lang);
				expect(refused).toEqual({
					status: 422,
					body: {
						error: { code: "validation", message: NOTHING_SENT[lang] },
					},
				});
			}
		expect(await db.drizzle.select().from(webhookEventDeliveries)).toHaveLength(
			1,
		);
		expect(post).not.toHaveBeenCalled();
		app.stop();
		db.close();
	});
});

describe("what the browser keeps", () => {
	test("a copy from another seed version is dropped for the new seed", async () => {
		const store = memoryStore();
		const before = engineOn({
			persist: snapshotPersist(store, undefined, "a"),
		});
		await call(before, "POST", "/api/v1/tasks", {
			projectId: seed.projectId,
			title: "Kept",
		});
		await before.saved();
		const same = engineOn({ persist: snapshotPersist(store, undefined, "a") });
		expect(await tasksOf(same)).toHaveLength(2);
		const newer = engineOn({ persist: snapshotPersist(store, undefined, "b") });
		expect(await tasksOf(newer)).toHaveLength(1);
	});

	test("reset goes back to the seed, its dates moved to today again", async () => {
		const later = TEST_EPOCH + 90 * 24 * 60 * 60 * 1000;
		const engine = engineOn(
			{ persist: snapshotPersist(memoryStore()) },
			() => later,
		);
		await call(engine, "POST", "/api/v1/tasks", {
			projectId: seed.projectId,
			title: "Mine",
		});
		await engine.reset();
		const page = await call<{ items: { dueDate: string | null }[] }>(
			engine,
			"GET",
			`/api/v1/projects/${seed.projectId}/tasks`,
		);
		expect(page.body.items.map((t) => t.dueDate)).toEqual(["2026-04-15"]);
	});

	test("storage lost in the middle of a visit is reported once", async () => {
		const store = memoryStore();
		let full = false;
		const write = store.write;
		store.write = async (entries) => {
			if (full) throw new Error("QuotaExceededError");
			return write(entries);
		};
		const onStorageLost = vi.fn();
		const engine = engineOn({
			persist: snapshotPersist(store),
			onStorageLost,
		});
		await call(engine, "GET", "/api/v1/auth/me");
		await engine.saved();
		expect(onStorageLost).not.toHaveBeenCalled();
		full = true;
		for (const title of ["One", "Two"]) {
			await call(engine, "POST", "/api/v1/tasks", {
				projectId: seed.projectId,
				title,
			});
			await engine.saved();
		}
		expect(onStorageLost).toHaveBeenCalledTimes(1);
	});
});
