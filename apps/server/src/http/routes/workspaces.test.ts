import { describe, expect, it } from "vitest";
import { makeTestApp, SETUP_BODY } from "../../testing/client";

type WorkspaceBody = { id: string; slug: string; name: string };
type ErrorBody = {
	error: { code: string; details?: { issues?: { path: string[] }[] } };
};

async function boot() {
	const t = await makeTestApp();
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: WorkspaceBody;
	}>("/setup", SETUP_BODY);
	const bea = await t.addMember({
		workspace: setup.body.workspace.id,
		inviterId: setup.body.user.id,
		email: "bea@example.com",
	});
	return { t, ana, bea: bea.client, workspace: setup.body.workspace };
}

describe("GET /workspaces", () => {
	it("lists the caller's workspaces", async () => {
		const { ana } = await boot();
		const res = await ana.get<WorkspaceBody[]>("/workspaces");
		expect(res.status).toBe(200);
		expect(res.body.map((w) => w.slug)).toEqual(["equipo-uno"]);
	});

	it("answers 401 without a session", async () => {
		const { t } = await boot();
		expect((await t.client().get("/workspaces")).status).toBe(401);
	});
});

describe("POST /workspaces", () => {
	it("creates a workspace (201) for an instance admin", async () => {
		const { ana } = await boot();
		const res = await ana.post<WorkspaceBody>("/workspaces", {
			name: "Otro Espacio",
		});
		expect(res.status).toBe(201);
		expect(res.body.slug).toBe("otro-espacio");
	});

	it("answers 401 without a session and 403 for a non-admin", async () => {
		const { t, bea } = await boot();
		expect((await t.client().post("/workspaces", { name: "X Y" })).status).toBe(
			401,
		);
		const res = await bea.post<ErrorBody>("/workspaces", { name: "Nuevo" });
		expect(res.status).toBe(403);
	});

	it("rejects an invalid body with 422 and the failing path", async () => {
		const { ana } = await boot();
		const res = await ana.post<ErrorBody>("/workspaces", { name: "" });
		expect(res.status).toBe(422);
		expect(res.body.error.details?.issues?.[0]?.path).toEqual(["name"]);
	});

	it("answers 409 for a taken slug", async () => {
		const { ana } = await boot();
		const res = await ana.post<ErrorBody>("/workspaces", {
			name: "Distinto",
			slug: "equipo-uno",
		});
		expect(res.status).toBe(409);
	});
});

describe("GET /workspaces/:ws", () => {
	it("accepts an id or a slug", async () => {
		const { ana, workspace } = await boot();
		const bySlug = await ana.get<WorkspaceBody>(
			`/workspaces/${workspace.slug}`,
		);
		const byId = await ana.get<WorkspaceBody>(`/workspaces/${workspace.id}`);
		expect(bySlug.status).toBe(200);
		expect(byId.body.id).toBe(workspace.id);
	});

	it("answers 401 without a session", async () => {
		const { t, workspace } = await boot();
		expect((await t.client().get(`/workspaces/${workspace.slug}`)).status).toBe(
			401,
		);
	});

	it("answers 404 for a workspace the caller does not belong to", async () => {
		const { ana, bea } = await boot();
		await ana.post("/workspaces", { name: "Otro Espacio" });
		const res = await bea.get<ErrorBody>("/workspaces/otro-espacio");
		expect(res.status).toBe(404);
		const missing = await bea.get<ErrorBody>("/workspaces/no-existe");
		expect(missing.status).toBe(404);
	});
});

describe("PATCH /workspaces/:ws", () => {
	it("renames as an admin", async () => {
		const { ana, workspace } = await boot();
		const res = await ana.patch<WorkspaceBody>(
			`/workspaces/${workspace.slug}`,
			{
				name: "Equipo Dos",
			},
		);
		expect(res.status).toBe(200);
		expect(res.body.name).toBe("Equipo Dos");
	});

	it("answers 401 without a session and 403 for a plain member", async () => {
		const { t, bea, workspace } = await boot();
		const path = `/workspaces/${workspace.slug}`;
		expect((await t.client().patch(path, { name: "X Y" })).status).toBe(401);
		expect((await bea.patch(path, { name: "Intruso" })).status).toBe(403);
	});

	it("rejects an invalid body with 422", async () => {
		const { ana, workspace } = await boot();
		const res = await ana.patch<ErrorBody>(`/workspaces/${workspace.slug}`, {
			slug: "A",
		});
		expect(res.status).toBe(422);
	});
});
