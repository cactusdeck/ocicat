import { createHmac } from "node:crypto";
import { createTask } from "@cactusdeck/pulso-core";
import { WebhookDeliveryDTO, WebhookDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { bootWork } from "../../testing/work";
import type { WebhookPost, WebhookRequest } from "../../webhooks";

type ErrorBody = {
	error: { code: string; message: string; details?: Record<string, unknown> };
};
type Created = { webhook: WebhookDTO; secret: string };

const body = (over: Record<string, unknown> = {}) => ({
	url: "https://hooks.example.com/pulso",
	events: ["task.created", "comment.created"],
	...over,
});

async function boot(status = 200) {
	const posted: { url: string; request: WebhookRequest }[] = [];
	const post: WebhookPost = async (target, request) => {
		posted.push({ url: target.url.href, request });
		return { status };
	};
	const w = await bootWork({}, { webhookPost: post });
	return { ...w, posted };
}

describe("workspace webhook routes", () => {
	it("an admin creates (201, secret once), lists, changes and deletes", async () => {
		const w = await boot();
		const made = await w.ana.post<Created>(
			`/workspaces/${w.ws.slug}/webhooks`,
			body(),
		);
		expect(made.status).toBe(201);
		WebhookDTO.parse(made.body.webhook);
		expect(made.body.secret).toMatch(/^whsec_/);
		const list = await w.ana.get<WebhookDTO[]>(
			`/workspaces/${w.ws.id}/webhooks`,
		);
		expect(list.status).toBe(200);
		expect(list.body).toEqual([made.body.webhook]);
		expect(list.text).not.toContain(made.body.secret);
		const id = made.body.webhook.id;
		const patched = await w.ana.patch<{ webhook: WebhookDTO; secret?: string }>(
			`/webhooks/${id}`,
			{ active: false },
		);
		expect(patched.status).toBe(200);
		expect(patched.body.webhook.active).toBe(false);
		expect(patched.body.secret).toBeUndefined();
		const rotated = await w.ana.patch<{ webhook: WebhookDTO; secret: string }>(
			`/webhooks/${id}`,
			{ rotateSecret: true },
		);
		expect(rotated.body.secret).toMatch(/^whsec_/);
		expect(rotated.body.secret).not.toBe(made.body.secret);
		expect((await w.ana.delete(`/webhooks/${id}`)).status).toBe(204);
		expect(
			(await w.ana.get<WebhookDTO[]>(`/workspaces/${w.ws.id}/webhooks`)).body,
		).toEqual([]);
		expect((await w.ana.delete(`/webhooks/${id}`)).status).toBe(404);
	});

	it("a member or guest gets 403, no session 401, a token 403", async () => {
		const w = await boot();
		const made = await w.ana.post<Created>(
			`/workspaces/${w.ws.id}/webhooks`,
			body(),
		);
		const id = made.body.webhook.id;
		const routes = [
			["GET", `/workspaces/${w.ws.id}/webhooks`, undefined],
			["POST", `/workspaces/${w.ws.id}/webhooks`, body()],
			["PATCH", `/webhooks/${id}`, { active: false }],
			["DELETE", `/webhooks/${id}`, undefined],
			["POST", `/webhooks/${id}/ping`, undefined],
			["GET", `/webhooks/${id}/deliveries`, undefined],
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
		expect(w.posted).toHaveLength(0);
	});

	it("refuses an address the sender would refuse, with the reason; validation errors name the field", async () => {
		const w = await boot();
		for (const [url, why] of [
			["http://hooks.example.com/x", "http"],
			["https://10.0.0.5/hook", "private"],
			["https://169.254.169.254/latest", "blocked"],
		] as const) {
			const res = await w.ana.post<ErrorBody>(
				`/workspaces/${w.ws.id}/webhooks`,
				body({ url }),
			);
			expect(res.status, url).toBe(422);
			expect(res.body.error.details).toMatchObject({
				field: "url",
				reason: why,
			});
		}
		const none = await w.ana.post<ErrorBody>(
			`/workspaces/${w.ws.id}/webhooks`,
			body({ events: [] }),
		);
		expect(none.status).toBe(422);
		const ok = await w.ana.post<Created>(`/workspaces/${w.ws.id}/webhooks`, {
			...body({ url: "http://10.0.0.5/hook" }),
			allowPrivate: true,
		});
		expect(ok.status).toBe(201);
	});

	it("ping answers with the delivery's result; history and redeliver", async () => {
		const w = await boot(204);
		const made = await w.ana.post<Created>(
			`/workspaces/${w.ws.id}/webhooks`,
			body(),
		);
		const id = made.body.webhook.id;
		const ping = await w.ana.post<WebhookDeliveryDTO>(`/webhooks/${id}/ping`);
		expect(ping.status).toBe(200);
		WebhookDeliveryDTO.parse(ping.body);
		expect(ping.body).toMatchObject({
			event: "ping",
			state: "done",
			status: 204,
			attempt: 1,
		});
		expect(w.posted).toHaveLength(1);
		const sent = w.posted[0];
		expect(sent?.url).toBe("https://hooks.example.com/pulso");
		expect(sent?.request.headers["ocicat-event"]).toBe("ping");
		expect(sent?.request.headers["ocicat-delivery"]).toBe(ping.body.id);
		const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
			String(sent?.request.headers["ocicat-signature"]),
		);
		expect(m?.[2]).toBe(
			createHmac("sha256", made.body.secret)
				.update(`${m?.[1]}.${sent?.request.body}`)
				.digest("hex"),
		);

		await createTask(w.t.ctx, w.admin, { projectId: w.open.id, title: "T" });
		const history = await w.ana.get<WebhookDeliveryDTO[]>(
			`/webhooks/${id}/deliveries`,
		);
		expect(history.status).toBe(200);
		expect(history.body.map((d) => d.event)).toEqual(["task.created", "ping"]);
		const again = await w.ana.post<WebhookDeliveryDTO>(
			`/webhook-deliveries/${ping.body.id}/redeliver`,
		);
		expect(again.status).toBe(200);
		expect(again.body).toMatchObject({ event: "ping", state: "done" });
		expect(again.body.id).not.toBe(ping.body.id);
		const first = JSON.parse(String(w.posted[0]?.request.body)) as {
			id: string;
		};
		const second = JSON.parse(String(w.posted[1]?.request.body)) as {
			id: string;
		};
		expect(second.id).toBe(first.id);
		const bea = await w.bea.client.post<ErrorBody>(
			`/webhook-deliveries/${ping.body.id}/redeliver`,
		);
		expect(bea.status).toBe(403);
		const ghost = await w.ana.post<ErrorBody>(
			"/webhook-deliveries/does-not-exist/redeliver",
		);
		expect(ghost.status).toBe(404);
	});
});
