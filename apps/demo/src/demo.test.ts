import { mailOutbox, projects, tasks } from "@cactusdeck/pulso-core";
import { TEST_EPOCH } from "@cactusdeck/pulso-core/testing";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import { createCookieJar } from "./cookieJar";
import { openDemoDb } from "./db";
import { createDemoApp, NO_UPLOADS } from "./demoApp";
import { createEngine } from "./engine";
import { type SnapshotStore, snapshotPersist } from "./persist";
import { makeTestSeed, type TestSeed } from "./testSeed";

const ORIGIN = "https://demo.test";
const DAY = 24 * 60 * 60 * 1000;
const noTimers = () => () => {};

let seed: TestSeed;
beforeAll(async () => {
	seed = await makeTestSeed();
});

// Nothing in the demo may reach the network: any call fails the test.
const realFetch = globalThis.fetch;
beforeEach(() => {
	globalThis.fetch = vi.fn(async () => {
		throw new Error("the demo called fetch");
	}) as typeof fetch;
});
afterEach(() => {
	expect(globalThis.fetch).not.toHaveBeenCalled();
	globalThis.fetch = realFetch;
});

/** An in-memory atomic store; `failOn` makes the nth `write` throw before it applies. */
function memoryStore(
	failOn?: number,
): SnapshotStore & { data: Map<string, unknown> } {
	const data = new Map<string, unknown>();
	let writes = 0;
	return {
		data,
		read: async (key) => data.get(key),
		write: async (entries) => {
			writes++;
			if (writes === failOn) throw new Error("the tab was closed");
			for (const [key, value] of entries)
				if (value === undefined) data.delete(key);
				else data.set(key, value);
		},
	};
}

function engineOn(store: SnapshotStore | null, now = () => TEST_EPOCH) {
	return createEngine({
		loadSeed: async () => ({
			bytes: seed.bytes,
			meta: { builtAt: seed.builtAt },
		}),
		persist: snapshotPersist(store),
		now,
		publicUrl: ORIGIN,
		schedule: noTimers,
		log: () => {},
	});
}

const json = (method: string, path: string, body?: unknown, lang = "en") =>
	new Request(`${ORIGIN}/api/v1${path}`, {
		method,
		headers: {
			"content-type": "application/json",
			"accept-language": lang,
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});

describe("the database", () => {
	test("openDemoDb(seed) lists the seed's projects", async () => {
		const db = await openDemoDb(seed.bytes);
		const rows = await db.drizzle
			.select({ name: projects.name })
			.from(projects);
		expect(rows.map((r) => r.name)).toEqual(["Web"]);
		db.close();
	});
});

describe("the app over the demo's database", () => {
	test("a task created with the session's cookie is listed; no cookie is 401", async () => {
		const db = await openDemoDb(seed.bytes);
		const app = createDemoApp(db, () => TEST_EPOCH, {
			publicUrl: ORIGIN,
			schedule: noTimers,
		});
		const token = await app.signInOwner();
		const jar = createCookieJar(ORIGIN);
		jar.set(app.cookieName, token);

		const created = await app.fetch(
			jar.attach(
				json("POST", "/tasks", {
					projectId: seed.projectId,
					title: "From the demo",
				}),
			),
		);
		expect(created.status).toBe(201);
		const listed = await app.fetch(
			jar.attach(json("GET", `/projects/${seed.projectId}/tasks`)),
		);
		expect(listed.status).toBe(200);
		expect(JSON.stringify(await listed.json())).toContain("From the demo");

		const anonymous = await app.fetch(
			json("POST", "/tasks", { projectId: seed.projectId, title: "Nobody" }),
		);
		expect(anonymous.status).toBe(401);

		// exportBytes → openDemoDb keeps the task.
		const copy = await openDemoDb(db.exportBytes());
		const titles = await copy.drizzle
			.select({ title: tasks.title })
			.from(tasks);
		expect(titles.map((t) => t.title)).toContain("From the demo");
		app.stop();
		copy.close();
		db.close();
	});

	test("an upload is 413 with the demo's message, in both languages", async () => {
		const engine = engineOn(null);
		const page = (await (
			await engine.handle(json("GET", `/projects/${seed.projectId}/tasks`))
		).json()) as { items: { id: string }[] };
		const [task] = page.items;
		expect(task).toBeDefined();
		for (const lang of ["es", "en"] as const) {
			const res = await engine.handle(
				new Request(
					`${ORIGIN}/api/v1/tasks/${task?.id}/attachments?name=a.txt`,
					{
						method: "POST",
						headers: { "content-type": "text/plain", "accept-language": lang },
						body: "hello",
					},
				),
			);
			expect(res.status).toBe(413);
			expect(await res.json()).toEqual({
				error: { code: "too_large", message: NO_UPLOADS[lang] },
			});
		}
	});

	test("a mention's mail stays in the outbox and nothing reaches the network", async () => {
		const db = await openDemoDb(seed.bytes);
		const app = createDemoApp(db, () => TEST_EPOCH, {
			publicUrl: ORIGIN,
			schedule: noTimers,
		});
		const jar = createCookieJar(ORIGIN);
		jar.set(app.cookieName, await app.signInOwner());
		const [task] = await db.drizzle
			.select({ id: tasks.id })
			.from(tasks)
			.limit(1);
		const res = await app.fetch(
			jar.attach(
				json("POST", `/tasks/${task?.id}/comments`, {
					body: `<@${seed.brunoId}> can you look at this?`,
				}),
			),
		);
		expect(res.status).toBe(201);
		const queued = await db.drizzle
			.select({
				userId: mailOutbox.userId,
				kind: mailOutbox.kind,
				status: mailOutbox.status,
				sentAt: mailOutbox.sentAt,
			})
			.from(mailOutbox);
		expect(queued).toEqual([
			{ userId: seed.brunoId, kind: "notice", status: "pending", sentAt: null },
		]);
		app.stop();
		db.close();
	});
});

describe("the cookie jar", () => {
	test("absorb keeps Set-Cookie out of the response and attach sends it back", async () => {
		const jar = createCookieJar(ORIGIN);
		const res = jar.absorb(
			new Response("{}", {
				headers: {
					"set-cookie": "pulso_session=abc; Path=/; HttpOnly",
					"x-other": "1",
				},
			}),
		);
		expect(res.headers.getSetCookie()).toEqual([]);
		expect(res.headers.get("x-other")).toBe("1");
		const next = jar.attach(
			new Request(`${ORIGIN}/api/v1/auth/me`, { method: "POST" }),
		);
		expect(next.headers.get("cookie")).toBe("pulso_session=abc");
		// A browser sends Origin on a write; a request inside a worker does not show it.
		expect(next.headers.get("origin")).toBe(ORIGIN);
		expect(next.method).toBe("POST");
		expect(await next.text()).toBe("");

		jar.absorb(
			new Response(null, {
				headers: { "set-cookie": "pulso_session=; Max-Age=0; Path=/" },
			}),
		);
		expect(
			jar.attach(new Request(`${ORIGIN}/x`)).headers.get("cookie"),
		).toBeNull();
	});
});

describe("persistence", () => {
	test("a save cut between the write and the swap leaves the previous copy whole", async () => {
		const store = memoryStore(6);
		const first = snapshotPersist(store);
		await first.save(new Uint8Array([1]));
		await first.save(new Uint8Array([2]));
		// The second write of this save (the swap) fails.
		const cut = snapshotPersist(store);
		await cut.save(new Uint8Array([3]));
		expect(await snapshotPersist(store).load()).toEqual(new Uint8Array([2]));
	});

	test("without storage everything stays in memory", async () => {
		const persist = snapshotPersist(null);
		expect(persist.available).toBe(false);
		await persist.save(new Uint8Array([1]));
		expect(await persist.load()).toBeNull();

		const engine = engineOn(null);
		expect(await engine.persistent()).toBe(false);
		const made = await engine.handle(
			json("POST", "/tasks", { projectId: seed.projectId, title: "In memory" }),
		);
		expect(made.status).toBe(201);
		const listed = await engine.handle(
			json("GET", `/projects/${seed.projectId}/tasks`),
		);
		expect(JSON.stringify(await listed.json())).toContain("In memory");
	});

	test("a reload opens the saved copy, not the seed", async () => {
		const store = memoryStore();
		const engine = engineOn(store);
		await engine.handle(
			json("POST", "/tasks", { projectId: seed.projectId, title: "Saved" }),
		);
		await engine.saved();
		const reloaded = engineOn(store);
		const listed = await reloaded.handle(
			json("GET", `/projects/${seed.projectId}/tasks`),
		);
		expect(JSON.stringify(await listed.json())).toContain("Saved");
	});
});

describe("a seed opened long after it was made", () => {
	test("90 days later the session works and every date moved with the clock", async () => {
		const later = TEST_EPOCH + 90 * DAY + 3_600_000;
		const engine = engineOn(null, () => later);
		const me = await engine.handle(json("GET", "/auth/me"));
		expect(me.status).toBe(200);
		const listed = (await (
			await engine.handle(json("GET", `/projects/${seed.projectId}/tasks`))
		).json()) as unknown;
		const text = JSON.stringify(listed);
		// The seed's task was due 2026-01-15; 90 days later it is due 2026-04-15.
		expect(text).toContain("2026-04-15");
		expect(text).not.toContain("2026-01-15");
	});

	test("after signing out the demo signs the owner in again", async () => {
		const engine = engineOn(null);
		expect(
			(await engine.handle(json("POST", "/auth/logout"))).status,
		).toBeLessThan(300);
		expect((await engine.handle(json("GET", "/auth/me"))).status).toBe(200);
	});
});

test("the database is saved when something was written, not after every read", async () => {
	const store = memoryStore();
	const engine = engineOn(store);
	await engine.handle(json("GET", "/auth/me"));
	await engine.saved();
	// The seed, then the owner's new session.
	const first = store.data.get("current");
	expect(first).toBe(2);
	await engine.handle(json("GET", "/auth/me"));
	await engine.handle(json("POST", "/workspaces/studio/tasks/search", {}));
	await engine.saved();
	expect(store.data.get("current")).toBe(first);
	await engine.handle(
		json("POST", "/tasks", { projectId: seed.projectId, title: "Written" }),
	);
	await engine.saved();
	expect(store.data.get("current")).toBe(3);
});
