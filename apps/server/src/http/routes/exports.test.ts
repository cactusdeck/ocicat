import { once } from "node:events";
import { type ClientRequest, type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { EXPORT_PAGE, schema } from "@cactusdeck/pulso-core";
import {
	CSV_COLUMNS,
	normalizeSearch,
	PulsoExport,
} from "@cactusdeck/pulso-shared";
import { serve } from "@hono/node-server";
import { describe, expect, it } from "vitest";
import { todayIn } from "../../cycleJobs";
import { bearer, mintToken } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string; message: string } };
type Work = Awaited<ReturnType<typeof bootWork>>;

/** `count` tasks in the open project, written straight to the database (fast). */
async function seedOpenTasks(w: Work, count: number) {
	const statusId = w.open.statuses[0]?.id ?? "";
	const rows = Array.from({ length: count }, (_, i) => {
		const title = `Tarea ${i + 1} para exportar`;
		return {
			id: `big-${i + 1}`,
			projectId: w.open.id,
			number: i + 1,
			title,
			searchText: normalizeSearch(title),
			description: `Descripción ${i + 1}. `.repeat(8),
			statusId,
			priority: "medium" as const,
			rank: `a${String(i + 1).padStart(6, "0")}`,
			createdBy: w.admin.userId,
			createdAt: 1_000 + i,
			updatedAt: 2_000 + i,
		};
	});
	for (let i = 0; i < rows.length; i += 400)
		await w.t.ctx.db.insert(schema.tasks).values(rows.slice(i, i + 400));
}

/** Counts every statement sent to the database from now on; `stop()` restores the client. */
function statementCounter(w: Work) {
	type Client = { execute(...a: unknown[]): Promise<unknown> };
	const client = (w.t.ctx.db as unknown as { $client: Client }).$client;
	const execute = client.execute;
	const counter = {
		count: 0,
		stop() {
			client.execute = execute;
		},
	};
	client.execute = (...args) => {
		counter.count++;
		return execute.apply(client, args);
	};
	return counter;
}

describe("export routes", () => {
	it("an admin downloads the workspace as JSON and CSV: attachment, dated name, no-store", async () => {
		const w = await bootWork();
		const day = todayIn(w.t.config.timeZone, w.t.ctx.now());
		const json = await w.ana.get(`/workspaces/${w.ws.id}/export.json`);
		expect(json.status).toBe(200);
		expect(json.res.headers.get("content-type")).toBe(
			"application/json; charset=utf-8",
		);
		expect(json.res.headers.get("content-disposition")).toBe(
			`attachment; filename="pulso-${w.ws.slug}-${day}.json"`,
		);
		expect(json.res.headers.get("cache-control")).toBe("no-store");
		const doc = PulsoExport.parse(json.body);
		expect(doc.scope).toBe("workspace");
		expect(doc.members?.map((m) => m.email).sort()).toEqual([
			"ana@example.com",
			"bea@example.com",
			"gus@example.com",
		]);
		// The admin reads the restricted project too.
		expect(doc.tasks.map((t) => t.ref)).toEqual(["SEC-1"]);

		const csv = await w.ana.get(`/workspaces/${w.ws.slug}/export.csv`);
		expect(csv.status).toBe(200);
		expect(csv.res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
		expect(csv.res.headers.get("content-disposition")).toBe(
			`attachment; filename="pulso-${w.ws.slug}-${day}.csv"`,
		);
		expect(csv.res.headers.get("cache-control")).toBe("no-store");
		expect(csv.text.split("\r\n")[0]).toBe(CSV_COLUMNS.join(","));
		expect(csv.text).toContain("SEC-1");
	});

	it("the CSV starts with a UTF-8 BOM and arrives as a stream", async () => {
		const w = await bootWork();
		const res = await w.t.app.request(
			`/api/v1/workspaces/${w.ws.id}/export.csv`,
			{
				headers: {
					cookie: [...w.ana.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
				},
			},
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-length")).toBeNull();
		const reader = res.body?.getReader();
		const first = await reader?.read();
		expect([...(first?.value ?? []).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
		await reader?.cancel();
	});

	it("anyone who reads a project downloads it, without e-mails; guests without milestones", async () => {
		const w = await bootWork();
		const day = todayIn(w.t.config.timeZone, w.t.ctx.now());
		const json = await w.bea.client.get(`/projects/${w.open.id}/export.json`);
		expect(json.status).toBe(200);
		expect(json.res.headers.get("content-disposition")).toBe(
			`attachment; filename="pulso-OPN-${day}.json"`,
		);
		const doc = PulsoExport.parse(json.body);
		expect(doc.scope).toBe("project");
		expect(doc.members).toBeUndefined();
		expect(json.text).not.toContain("@example.com");
		expect(doc.milestones).toEqual([]);

		await w.t.ctx.db.insert(schema.projectMembers).values({
			projectId: w.open.id,
			userId: w.gus.user.id,
			createdAt: w.t.ctx.now(),
		});
		const guest = await w.gus.client.get(`/projects/${w.open.id}/export.json`);
		expect(guest.status).toBe(200);
		expect("milestones" in PulsoExport.parse(guest.body)).toBe(false);
		const csv = await w.gus.client.get(`/projects/${w.open.id}/export.csv`);
		expect(csv.status).toBe(200);
		expect(csv.res.headers.get("content-disposition")).toBe(
			`attachment; filename="pulso-OPN-${day}.csv"`,
		);
		expect(csv.text.split("\r\n")[0]).toBe(
			CSV_COLUMNS.filter((c) => c !== "Hito").join(","),
		);
	});

	it("a project the person cannot read is the same 404 as one that does not exist", async () => {
		const w = await bootWork();
		for (const ext of ["json", "csv"]) {
			const hidden = await w.bea.client.get<ErrorBody>(
				`/projects/${w.secret.id}/export.${ext}`,
			);
			const missing = await w.bea.client.get<ErrorBody>(
				`/projects/nope/export.${ext}`,
			);
			expect(hidden.status).toBe(404);
			expect(hidden.text).toBe(missing.text);
			expect(hidden.text).not.toContain("Secret");
		}
	});

	it("the workspace export is its admin's only; no session 401; a token 403 everywhere", async () => {
		const w = await bootWork();
		const routes = [
			`/workspaces/${w.ws.id}/export.json`,
			`/workspaces/${w.ws.id}/export.csv`,
		];
		for (const who of [w.bea.client, w.gus.client])
			for (const path of routes)
				expect({ path, status: (await who.get(path)).status }).toEqual({
					path,
					status: 403,
				});
		const all = [
			...routes,
			`/projects/${w.open.id}/export.json`,
			`/projects/${w.open.id}/export.csv`,
		];
		for (const path of all)
			expect((await w.t.client().get(path)).status).toBe(401);
		const tok = await mintToken(w.ana, w.ws.id);
		const c = w.t.client({ origin: null });
		for (const path of all) {
			const res = await c.get(path, bearer(tok.token));
			expect({ path, status: res.status }).toEqual({ path, status: 403 });
		}
	});

	it("a download cut midway stops the reading of pages (over a real socket)", async () => {
		const w = await bootWork();
		// 100 pages make some 40 MB: far past what the socket buffers of the
		// loopback hold (about 5 MB on macOS, up to some 10 MB on Linux), so a
		// reader that stops holds the server back well before the end.
		const PAGES = 100;
		await seedOpenTasks(w, PAGES * EXPORT_PAGE);
		const server = serve({
			fetch: w.t.app.fetch,
			port: 0,
			hostname: "127.0.0.1",
		});
		await once(server, "listening");
		const { port } = server.address() as AddressInfo;
		const cookie = [...w.ana.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
		const open = () =>
			new Promise<{ req: ClientRequest; res: IncomingMessage }>(
				(resolve, reject) => {
					const req = request(
						{
							host: "127.0.0.1",
							port,
							path: `/api/v1/workspaces/${w.ws.id}/export.json`,
							headers: { cookie },
						},
						(res) => resolve({ req, res }),
					);
					req.on("error", reject);
					req.end();
				},
			);
		/**
		 * Waits until no statement has run for two windows of `quietMs` in a row
		 * (a pause of the machine is not taken for the server waiting).
		 */
		const stillAfter = async (counter: { count: number }, quietMs = 600) => {
			let quiet = 0;
			for (let last = counter.count; quiet < 2; ) {
				await sleep(quietMs);
				quiet = counter.count === last ? quiet + 1 : 0;
				last = counter.count;
			}
			return counter.count;
		};
		try {
			const whole = statementCounter(w);
			const all = await open();
			let size = 0;
			for await (const chunk of all.res) size += (chunk as Buffer).byteLength;
			whole.stop();
			// Every page is read for the whole file.
			expect(size).toBeGreaterThan(PAGES * 300_000);
			expect(size).toBeGreaterThan(30_000_000);
			expect(whole.count).toBeGreaterThan(PAGES * 2);

			const cut = statementCounter(w);
			const { req, res } = await open();
			// A reader that takes the first bytes and then stops reading: the server holds back.
			await new Promise((resolve) => res.once("data", resolve));
			res.pause();
			const held = await stillAfter(cut);
			expect(held).toBeLessThan(whole.count * 0.6);
			// Then it goes away: not one more page is read.
			req.destroy();
			await sleep(1500);
			cut.stop();
			expect(cut.count).toBe(held);
		} finally {
			server.close();
		}
	}, 60_000);
});
