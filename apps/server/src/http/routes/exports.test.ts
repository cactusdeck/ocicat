import { schema } from "@cactusdeck/pulso-core";
import { CSV_COLUMNS, PulsoExport } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { todayIn } from "../../cycleJobs";
import { bearer, mintToken } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string; message: string } };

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
});
