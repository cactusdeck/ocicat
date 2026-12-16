import { createHmac } from "node:crypto";
import { createTask, getTaskById, integrations } from "@ocicat/core";
import {
	type CreatedGithubIntegrationDTO,
	GithubIntegrationDTO,
} from "@ocicat/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = {
	error: { code: string; message: string; details?: Record<string, unknown> };
};

const sign = (secret: string, body: string) =>
	`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

const pr = (title = "OPN-1 fix", action = "opened", merged = false) =>
	JSON.stringify({
		action,
		number: 7,
		pull_request: {
			number: 7,
			title,
			body: null,
			html_url: "https://github.com/acme/web/pull/7",
			state: action === "closed" ? "closed" : "open",
			draft: false,
			merged,
			user: { login: "octo" },
			head: { ref: "main" },
		},
		repository: { full_name: "acme/web" },
	});

async function boot() {
	const w = await bootWork();
	const made = await w.ana.post<CreatedGithubIntegrationDTO>(
		`/workspaces/${w.ws.slug}/integrations/github`,
		{ label: "acme/web" },
	);
	expect(made.status).toBe(201);
	const { integration, secret } = made.body;
	// GitHub sends neither a cookie nor an Origin.
	const github = w.t.client({ origin: null, ip: "140.82.115.1" });
	let n = 0;
	const deliver = (
		body: string,
		opts: {
			event?: string;
			delivery?: string;
			signature?: string | null;
			id?: string;
			headers?: Record<string, string>;
		} = {},
	) => {
		const headers: Record<string, string> = {
			...opts.headers,
			"content-type": "application/json",
			"x-github-event": opts.event ?? "pull_request",
			"x-github-delivery": opts.delivery ?? `d-${++n}`,
		};
		const sig =
			opts.signature === undefined ? sign(secret, body) : opts.signature;
		if (sig !== null) headers["x-hub-signature-256"] = sig;
		return github.request<unknown>(
			"POST",
			`/integrations/github/${opts.id ?? integration.id}/events`,
			body,
			headers,
		);
	};
	return { ...w, integration, secret, github, deliver };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("GitHub events route", () => {
	it("a signed pull request links and moves; the events address is the public one", async () => {
		const w = await boot();
		expect(w.integration.eventsUrl).toBe(
			`${w.t.config.publicUrl}/api/v1/integrations/github/${w.integration.id}/events`,
		);
		const task = await createTask(w.t.ctx, w.admin, {
			projectId: w.open.id,
			title: "Login",
		});
		const res = await w.deliver(pr());
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ linked: 1, moved: 1 });
		const detail = await getTaskById(w.t.ctx, w.admin, task.id);
		expect(detail.links).toMatchObject([
			{ kind: "pr", repo: "acme/web", number: 7, state: "open" },
		]);
		const seen = await w.ana.get<GithubIntegrationDTO[]>(
			`/workspaces/${w.ws.id}/integrations/github`,
		);
		expect(seen.body[0]?.lastEventAt).not.toBeNull();
	});

	it("a bad, missing or foreign signature and an invented id get the very same 404", async () => {
		const w = await boot();
		const body = pr();
		const answers = [
			await w.deliver(body, { signature: "sha256=00" }),
			await w.deliver(body, { signature: null }),
			await w.deliver(body, { signature: sign("whsec_other", body) }),
			await w.deliver(body, { signature: sign(w.secret, `${body} `) }),
			await w.deliver(body, { id: "00000000-0000-0000-0000-000000000000" }),
		];
		const [first] = answers;
		for (const a of answers) {
			expect(a.status).toBe(404);
			expect(a.text).toBe(first?.text);
		}
		expect((first?.body as ErrorBody | undefined)?.error.code).toBe(
			"not_found",
		);
	});

	it("checks size first: 1 MB + 1 is 413, also for an unknown id", async () => {
		const w = await boot();
		const big = `{"x":"${"a".repeat(1024 * 1024 - 7)}"}`;
		expect(big.length).toBe(1024 * 1024 + 1);
		expect((await w.deliver(big)).status).toBe(413);
		// The declared size (GitHub always sends it) is checked before the id.
		const declared = { "content-length": String(big.length) };
		expect(
			(await w.deliver(big, { id: "nope", headers: declared })).status,
		).toBe(413);
		const fits = `{"x":"${"a".repeat(1024 * 1024 - 8)}"}`;
		expect((await w.deliver(fits, { event: "issues" })).status).toBe(204);
	});

	it("a signed body that is not JSON is 400; ping and unknown events are 204", async () => {
		const w = await boot();
		const bad = await w.deliver("payload=%7B%7D");
		expect(bad.status).toBe(400);
		expect((bad.body as ErrorBody).error.message).toMatch(/application\/json/);
		expect(
			(await w.deliver(JSON.stringify({ zen: "hello" }), { event: "ping" }))
				.status,
		).toBe(204);
		expect(
			(await w.deliver(JSON.stringify({ action: "x" }), { event: "issues" }))
				.status,
		).toBe(204);
	});

	it("the same delivery twice has one effect", async () => {
		const w = await boot();
		const task = await createTask(w.t.ctx, w.admin, {
			projectId: w.open.id,
			title: "Login",
		});
		const first = await w.deliver(pr(), { delivery: "abc" });
		const again = await w.deliver(pr(), { delivery: "abc" });
		expect(first.body).toEqual({ linked: 1, moved: 1 });
		expect(again.status).toBe(200);
		expect(again.body).toEqual({ linked: 0, moved: 0 });
		const detail = await getTaskById(w.t.ctx, w.admin, task.id);
		expect(detail.links).toHaveLength(1);
	});

	it("only rejections count toward the per-IP limit; a signed delivery is never limited", async () => {
		const w = await boot();
		for (let i = 0; i < 60; i++)
			expect((await w.deliver(pr(), { signature: null })).status).toBe(404);
		const limited = await w.deliver(pr(), { signature: null });
		expect(limited.status).toBe(429);
		expect((await w.deliver(pr())).status).toBe(200);
		w.t.clock.now += 61_000;
		expect((await w.deliver(pr(), { signature: null })).status).toBe(404);
	});

	it("a missing signature or an unknown id is refused before the body is read or the secret decrypted", async () => {
		const w = await boot();
		const decrypt = vi.spyOn(w.t.ctx.secrets, "decrypt");
		// A body that never ends: reading it would never answer.
		const post = (id: string, signature?: string) => {
			const headers: Record<string, string> = {
				"content-type": "application/json",
				"x-github-event": "pull_request",
				"x-github-delivery": "d-1",
			};
			if (signature) headers["x-hub-signature-256"] = signature;
			return w.t.app.request(
				`/api/v1/integrations/github/${id}/events`,
				{
					method: "POST",
					headers,
					body: new ReadableStream<Uint8Array>({ pull() {} }),
					duplex: "half",
				} as RequestInit,
				{ incoming: { socket: { remoteAddress: "140.82.115.9" } } },
			);
		};
		const fake = `sha256=${"0".repeat(64)}`;
		expect((await post(w.integration.id)).status).toBe(404);
		expect((await post(w.integration.id, "sha256=00")).status).toBe(404);
		expect(
			(await post("00000000-0000-0000-0000-000000000000", fake)).status,
		).toBe(404);
		expect(decrypt).not.toHaveBeenCalled();
		// They count: over the limit, the same requests get 429 at once.
		for (let i = 0; i < 57; i++) await post(w.integration.id);
		expect((await post(w.integration.id)).status).toBe(429);
		expect((await post("nope", fake)).status).toBe(429);
		expect(decrypt).not.toHaveBeenCalled();
	});

	it("an unreadable secret is a 404 and one log line, never the secret or the signature", async () => {
		const w = await boot();
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const warns = vi.spyOn(console, "warn").mockImplementation(() => {});
		const logs = vi.spyOn(console, "log").mockImplementation(() => {});
		await w.t.ctx.db
			.update(integrations)
			.set({ secretEnc: "broken" })
			.where(eq(integrations.id, w.integration.id));
		const body = pr();
		const res = await w.deliver(body);
		expect(res.status).toBe(404);
		expect(w.t.ctx.warnings).toHaveLength(1);
		const printed = [
			...w.t.ctx.warnings,
			...[errors, warns, logs].flatMap((s) => s.mock.calls.flat().map(String)),
		].join("\n");
		expect(printed).not.toContain(w.secret);
		expect(printed).not.toContain(sign(w.secret, body));
	});
});

describe("GitHub integration management routes", () => {
	it("an admin lists, changes, rotates and disconnects", async () => {
		const w = await boot();
		GithubIntegrationDTO.parse(w.integration);
		expect(w.secret).toMatch(/^whsec_/);
		const list = await w.ana.get<GithubIntegrationDTO[]>(
			`/workspaces/${w.ws.id}/integrations/github`,
		);
		expect(list.status).toBe(200);
		expect(list.body).toEqual([w.integration]);
		expect(list.text).not.toContain(w.secret);
		const patched = await w.ana.patch<GithubIntegrationDTO>(
			`/integrations/${w.integration.id}`,
			{ moveOnMerge: false },
		);
		expect(patched.status).toBe(200);
		expect(patched.body.moveOnMerge).toBe(false);
		const rotated = await w.ana.post<CreatedGithubIntegrationDTO>(
			`/integrations/${w.integration.id}/rotate-secret`,
		);
		expect(rotated.status).toBe(200);
		expect(rotated.body.secret).not.toBe(w.secret);
		// The old secret no longer signs.
		expect((await w.deliver(pr())).status).toBe(404);
		const body = pr();
		expect(
			(
				await w.deliver(body, {
					signature: sign(rotated.body.secret, body),
				})
			).status,
		).toBe(200);
		expect(
			(await w.ana.delete(`/integrations/${w.integration.id}`)).status,
		).toBe(204);
		expect(
			(
				await w.deliver(body, {
					signature: sign(rotated.body.secret, body),
				})
			).status,
		).toBe(404);
	});

	it("a member or guest gets 403, no session 401, a token 403", async () => {
		const w = await boot();
		const id = w.integration.id;
		const routes = [
			["GET", `/workspaces/${w.ws.id}/integrations/github`, undefined],
			["POST", `/workspaces/${w.ws.id}/integrations/github`, { label: "x" }],
			["PATCH", `/integrations/${id}`, { moveOnOpen: false }],
			["POST", `/integrations/${id}/rotate-secret`, undefined],
			["DELETE", `/integrations/${id}`, undefined],
		] as const;
		for (const who of [w.bea.client, w.gus.client])
			for (const [method, path, b] of routes)
				expect({
					method,
					path,
					status: (await who.request(method, path, b)).status,
				}).toEqual({ method, path, status: 403 });
		for (const [method, path, b] of routes)
			expect((await w.t.client().request(method, path, b)).status).toBe(401);
		const tok = await mintToken(w.ana, w.ws.id);
		const c = w.t.client({ origin: null });
		for (const [method, path, b] of routes)
			expect({
				method,
				path,
				status: (await c.request(method, path, b, bearer(tok.token))).status,
			}).toEqual({ method, path, status: 403 });
	});
});
