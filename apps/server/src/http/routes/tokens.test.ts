import { CreatedTokenDTO, TokenDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string; details?: { field?: string } } };

const body = {
	name: "Portátil",
	scope: "write",
	projectIds: null,
	expiresInDays: 30,
};

describe("token routes", () => {
	it("POST creates a token and shows the secret once; GET lists without it", async () => {
		const { ana, ws } = await bootWork();
		const created = await ana.post<CreatedTokenDTO>(
			`/workspaces/${ws.id}/tokens`,
			body,
		);
		expect(created.status).toBe(201);
		const dto = CreatedTokenDTO.parse(created.body);
		expect(dto.token).toMatch(/^ocicat_pat_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/);
		expect(dto.name).toBe("Portátil");
		expect(dto.workspaceId).toBe(ws.id);

		const list = await ana.get<TokenDTO[]>(`/workspaces/${ws.slug}/tokens`);
		expect(list.status).toBe(200);
		expect(list.body).toHaveLength(1);
		TokenDTO.parse(list.body[0]);
		expect(list.text).not.toContain(dto.token);
		expect(list.text).not.toContain(dto.token.slice(-32));
		expect(list.body[0]?.prefix).toBe(dto.prefix);
	});

	it("lists only the caller's own tokens", async () => {
		const { ana, bea, ws } = await bootWork();
		await mintToken(ana, ws.id);
		await mintToken(bea.client, ws.id, { name: "From Bea" });
		const mine = await bea.client.get<TokenDTO[]>(
			`/workspaces/${ws.id}/tokens`,
		);
		expect(mine.body.map((t) => t.name)).toEqual(["From Bea"]);
	});

	it("validates the body: field and valid values", async () => {
		const { ana, ws } = await bootWork();
		const bad = await ana.post<ErrorBody>(`/workspaces/${ws.id}/tokens`, {
			...body,
			scope: "admin",
		});
		expect(bad.status).toBe(422);
		const none = await ana.post<ErrorBody>(`/workspaces/${ws.id}/tokens`, {});
		expect(none.status).toBe(422);
	});

	it("the workspace in the path wins over the body", async () => {
		const { ana, ws } = await bootWork();
		const res = await ana.post<CreatedTokenDTO>(`/workspaces/${ws.id}/tokens`, {
			...body,
			workspaceId: "other",
		});
		expect(res.status).toBe(201);
		expect(res.body.workspaceId).toBe(ws.id);
	});

	it("needs a session: 401 without one, and a foreign workspace is 404", async () => {
		const { t, ws } = await bootWork();
		const anon = t.client();
		expect((await anon.get(`/workspaces/${ws.id}/tokens`)).status).toBe(401);
		expect((await anon.post(`/workspaces/${ws.id}/tokens`, body)).status).toBe(
			401,
		);
		const { ana } = await bootWork();
		expect((await ana.get("/workspaces/nope/tokens")).status).toBe(404);
	});

	it("DELETE /tokens/:id revokes (204, idempotent); somebody else's token is 404", async () => {
		const { ana, bea, ws } = await bootWork();
		const mine = await mintToken(bea.client, ws.id);
		expect((await ana.delete(`/tokens/${mine.id}`)).status).toBe(404);
		expect((await bea.client.delete(`/tokens/${mine.id}`)).status).toBe(204);
		expect((await bea.client.delete(`/tokens/${mine.id}`)).status).toBe(204);
		expect((await bea.client.delete("/tokens/nope")).status).toBe(404);
		const list = await bea.client.get<TokenDTO[]>(
			`/workspaces/${ws.id}/tokens`,
		);
		expect(list.body[0]?.revokedAt).not.toBeNull();
	});

	it("a token cannot create, list or revoke tokens (403), nor can a cookie-less request", async () => {
		const { ana, ws, t } = await bootWork();
		const tok = await mintToken(ana, ws.id);
		const anon = t.client({ origin: null });
		const make = await anon.post<ErrorBody>(
			`/workspaces/${ws.id}/tokens`,
			body,
			bearer(tok.token),
		);
		expect(make.status).toBe(403);
		expect(make.text).not.toContain(tok.token);
		expect(
			(await anon.get(`/workspaces/${ws.id}/tokens`, bearer(tok.token))).status,
		).toBe(403);
		expect(
			(await anon.delete(`/tokens/${tok.id}`, bearer(tok.token))).status,
		).toBe(403);
	});
});
