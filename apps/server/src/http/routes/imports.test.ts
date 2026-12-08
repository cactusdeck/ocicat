import { ImportJobDTO, JIRA_ENGLISH_COLUMNS } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import type { TestClient } from "../../testing/client";
import { bootWork } from "../../testing/work";

type ErrorBody = {
	error: { code: string; message: string; details?: Record<string, unknown> };
};

/** A small Jira "all fields" export: project `IMP`, `n` issues with a comment each. */
function jira(n: number): string {
	const lines = [
		"Summary,Issue key,Issue id,Status,Project key,Created,Comment",
	];
	for (let i = 1; i <= n; i++)
		lines.push(
			`Tarea ${i},IMP-${i},${i},To Do,IMP,01/Feb/24 10:30 AM,01/Feb/24 11:00 AM;acc-1;Hola ${i}`,
		);
	return `${lines.join("\n")}\n`;
}

const upload = (c: TestClient, ws: string, text: string, source = "jira") =>
	c.post<ImportJobDTO>(
		`/workspaces/${ws}/imports?source=${source}&name=${encodeURIComponent("export jira.csv")}`,
		text,
		{ "content-type": "text/csv" },
	);

const asProposed = (job: ImportJobDTO) => ({
	projects: (job.preview?.projects ?? []).map(({ externalId, key, name }) => ({
		externalId,
		key,
		name,
	})),
	statuses: [],
	people: [],
});

describe("import routes", () => {
	it("an admin uploads (201), the runner reads it, the admin starts it and it lands", async () => {
		const w = await bootWork();
		const up = await upload(w.ana, w.ws.slug, jira(3));
		expect(up.status).toBe(201);
		const job = ImportJobDTO.parse(up.body);
		expect(job).toMatchObject({
			source: "jira",
			state: "uploaded",
			fileName: "export jira.csv",
		});
		await w.t.imports.runNow();
		const read = await w.ana.get<ImportJobDTO>(`/imports/${job.id}`);
		expect(read.status).toBe(200);
		expect(read.body.state).toBe("ready");
		expect(read.body.preview?.projects).toEqual([
			{ externalId: "IMP", name: "IMP", key: "IMP", taskCount: 3 },
		]);
		const started = await w.ana.post<ImportJobDTO>(
			`/imports/${job.id}/start`,
			asProposed(read.body),
		);
		expect(started.status).toBe(200);
		expect(started.body.state).toBe("queued");
		await w.t.imports.runNow();
		const done = await w.ana.get<ImportJobDTO>(`/imports/${job.id}`);
		expect(done.body).toMatchObject({ state: "done", total: 3, done: 3 });
		const list = await w.ana.get<ImportJobDTO[]>(
			`/workspaces/${w.ws.id}/imports`,
		);
		expect(list.body.map((j) => j.id)).toEqual([job.id]);
		// Bea (a member) sees the new project: it is open to the workspace.
		const projects = await w.bea.client.get<{ key: string }[]>(
			`/workspaces/${w.ws.id}/projects`,
		);
		expect(projects.body.map((p) => p.key)).toContain("IMP");
	});

	it("a member or guest gets 403, no session 401, a token 403", async () => {
		const w = await bootWork();
		const made = await upload(w.ana, w.ws.id, jira(1));
		const id = made.body.id;
		const routes = [
			["GET", `/workspaces/${w.ws.id}/imports`, undefined],
			["POST", `/workspaces/${w.ws.id}/imports?source=jira`, "a,b"],
			["GET", `/imports/${id}`, undefined],
			["POST", `/imports/${id}/start`, { projects: [] }],
			["POST", `/imports/${id}/cancel`, undefined],
		] as const;
		for (const who of [w.bea.client, w.gus.client])
			for (const [method, path, b] of routes) {
				const res = await who.request<ErrorBody>(method, path, b);
				expect({ method, path, status: res.status }).toEqual({
					method,
					path,
					status: 403,
				});
			}
		for (const [method, path, b] of routes)
			expect((await w.t.client().request(method, path, b)).status).toBe(401);
		const tok = await mintToken(w.ana, w.ws.id);
		const c = w.t.client({ origin: null });
		for (const [method, path, b] of routes) {
			const res = await c.request(method, path, b, bearer(tok.token));
			expect({ method, path, status: res.status }).toEqual({
				method,
				path,
				status: 403,
			});
		}
		// Nothing of theirs reached the store: still the one upload.
		const list = await w.ana.get<ImportJobDTO[]>(
			`/workspaces/${w.ws.id}/imports`,
		);
		expect(list.body).toHaveLength(1);
	});

	it("an unknown import is 404; a bad source 422; a body over 25 MB 413; a second active import 409", async () => {
		const w = await bootWork();
		expect((await w.ana.get(`/imports/nope`)).status).toBe(404);
		const bad = await upload(w.ana, w.ws.id, jira(1), "asana");
		expect(bad.status).toBe(422);
		expect((bad.body as unknown as ErrorBody).error.details?.field).toBe(
			"source",
		);
		const huge = await w.ana.request<ErrorBody>(
			"POST",
			`/workspaces/${w.ws.id}/imports?source=jira`,
			"x",
			{
				"content-type": "text/csv",
				"content-length": String(26 * 1024 * 1024),
			},
		);
		expect(huge.status).toBe(413);
		const first = await upload(w.ana, w.ws.id, jira(2));
		await w.t.imports.runNow();
		const read = await w.ana.get<ImportJobDTO>(`/imports/${first.body.id}`);
		await w.ana.post(`/imports/${first.body.id}/start`, asProposed(read.body));
		const second = await upload(w.ana, w.ws.id, jira(2));
		expect(second.status).toBe(409);
		// Cancelling the active one frees the workspace.
		const cancelled = await w.ana.post<ImportJobDTO>(
			`/imports/${first.body.id}/cancel`,
		);
		expect(cancelled.status).toBe(200);
		expect(cancelled.body.state).toBe("cancelled");
		expect((await upload(w.ana, w.ws.id, jira(2))).status).toBe(201);
	});

	it("a file of another source fails with the reader's message", async () => {
		const w = await bootWork();
		const up = await upload(w.ana, w.ws.id, '{"cards":[]}');
		await w.t.imports.runNow();
		const read = await w.ana.get<ImportJobDTO>(`/imports/${up.body.id}`);
		expect(read.body).toMatchObject({
			state: "failed",
			error: { es: "Este archivo no parece una exportación de Jira" },
		});
	});

	it("a Jira CSV with translated columns fails with the advice to export in English", async () => {
		const w = await bootWork();
		const up = await upload(
			w.ana,
			w.ws.id,
			"Resumen,Clave de incidencia,ID de la incidencia,Estado\nUno,ABC-1,1,Listo\n",
		);
		await w.t.imports.runNow();
		const read = await w.ana.get<ImportJobDTO>(`/imports/${up.body.id}`);
		expect(read.body).toMatchObject({
			state: "failed",
			error: { es: JIRA_ENGLISH_COLUMNS.es },
		});
	});

	it("a key already used is 409 with a suggestion; a review with a broken body is 422", async () => {
		const w = await bootWork();
		const up = await upload(w.ana, w.ws.id, jira(1));
		await w.t.imports.runNow();
		const read = await w.ana.get<ImportJobDTO>(`/imports/${up.body.id}`);
		const input = asProposed(read.body);
		const taken = await w.ana.post<ErrorBody>(`/imports/${up.body.id}/start`, {
			...input,
			projects: input.projects.map((p) => ({ ...p, key: "OPN" })),
		});
		expect(taken.status).toBe(409);
		expect(taken.body.error.details).toMatchObject({
			field: "key",
			suggestion: "OPN2",
		});
		const broken = await w.ana.post<ErrorBody>(`/imports/${up.body.id}/start`, {
			projects: "todos",
		});
		expect(broken.status).toBe(422);
	});
});
