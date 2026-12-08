import {
	type AdminEventHookArgs,
	createTask,
	runTx,
	TOKEN_WRITES_PAUSED,
} from "@cactusdeck/pulso-core";
import type {
	CreatedTokenDTO,
	MeDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { sampleExtension } from "../../extensions/testing/sampleExtension";
import { bearer, mintToken } from "../../testing/bearer";
import { createClient, TEST_SESSION_COOKIE } from "../../testing/client";
import { bootWork } from "../../testing/work";

// DELETE /api/v1/workspaces/:ws/token-write-guard and what the workspace's
// admins are told: Settings → Agents & MCP, "Resume", for a token write pause
// whose extension is gone.

type ErrorBody = {
	error: { code: string; message: string; details?: { reason?: string } };
};

async function world() {
	const ext = sampleExtension();
	const w = await bootWork({}, { extension: ext });
	const { ctx } = w.t;
	const agent = await w.ana.post<{ id: string }>(
		`/workspaces/${w.ws.id}/agents`,
		{ name: "Bot" },
	);
	const bot = await w.ana.post<CreatedTokenDTO>(
		`/agents/${agent.body.id}/tokens`,
		{
			workspaceId: w.ws.id,
			name: "Bot",
			scope: "write",
			projectIds: null,
			expiresInDays: null,
		},
	);
	expect(bot.status).toBe(201);
	const task = await createTask(ctx, w.admin, {
		projectId: w.open.id,
		title: "One",
	});
	const events: AdminEventHookArgs["event"][] = [];
	ctx.hooks.adminEvents = [
		...ctx.hooks.adminEvents,
		async ({ event }) => {
			events.push(event);
		},
	];
	/** The sample pauses agents' tokens, then (unless told otherwise) goes away. */
	const pause = async (away = true) => {
		const host = ext.probe.host;
		if (!host) throw new Error("the sample was not set up");
		await runTx(ctx, (tx) =>
			host.workspaces.guardTokenWrites(tx, w.admin, w.ws.id, "agents"),
		);
		if (away) await w.t.extensions.deactivate();
	};
	/** No cookie and no Origin, like a script with a token. */
	const script = () =>
		createClient(w.t.app, w.t.config.publicUrl, { origin: null });
	const path = `/workspaces/${w.ws.id}/token-write-guard`;
	const meWorkspace = async (client: typeof w.ana) =>
		(await client.get<MeDTO>("/auth/me")).body.workspaces.find(
			(x) => x.workspace.id === w.ws.id,
		)?.workspace;
	return {
		...w,
		bot: bot.body.token,
		task,
		events,
		pause,
		script,
		path,
		meWorkspace,
	};
}

describe("DELETE /workspaces/:ws/token-write-guard", {
	timeout: 30_000,
}, () => {
	it("a workspace admin lifts a pause whose extension is gone: 204 and settings.changed", async () => {
		const w = await world();
		await w.pause();
		const res = await w.ana.delete(w.path);
		expect(res.status).toBe(204);
		expect(res.text).toBe("");
		expect(w.events.at(-1)).toEqual({
			kind: "settings.changed",
			workspaceId: w.ws.id,
			projectId: null,
			targetId: w.ws.id,
			data: { writePause: null },
		});
		const again = await w
			.script()
			.patch(`/tasks/${w.task.id}`, { title: "Once again" }, bearer(w.bot));
		expect(again.status).toBe(200);
	});

	it("is 409 while the extension that set it is active", async () => {
		const w = await world();
		await w.pause(false);
		const res = await w.ana.delete<ErrorBody>(w.path);
		expect(res.status).toBe(409);
		expect(res.body.error.code).toBe("conflict");
	});

	it("a member gets 403, a token 403, nobody 401, and a request without Origin is refused", async () => {
		const w = await world();
		await w.pause();
		expect((await w.bea.client.delete(w.path)).status).toBe(403);
		const own = await mintToken(w.ana, w.ws.id);
		expect((await w.script().delete(w.path, bearer(own.token))).status).toBe(
			403,
		);
		expect((await w.t.client().delete(w.path)).status).toBe(401);
		const cookie = `${TEST_SESSION_COOKIE}=${w.ana.cookies.get(TEST_SESSION_COOKIE)}`;
		expect((await w.script().delete(w.path, { cookie })).status).toBe(403);
		// Still paused.
		const res = await w
			.script()
			.patch<ErrorBody>(`/tasks/${w.task.id}`, { title: "No" }, bearer(w.bot));
		expect(res.status).toBe(403);
	});
});

describe("a paused agent token through REST", { timeout: 30_000 }, () => {
	it("is 403 with the pause's words and reason, and still reads", async () => {
		const w = await world();
		await w.pause();
		const res = await w
			.script()
			.patch<ErrorBody>(
				`/tasks/${w.task.id}`,
				{ title: "No" },
				{ ...bearer(w.bot), "accept-language": "es" },
			);
		expect(res.status).toBe(403);
		expect(res.body.error).toEqual({
			code: "forbidden",
			message: TOKEN_WRITES_PAUSED.es,
			details: { reason: "token_writes_paused" },
		});
		const read = await w.script().get(`/tasks/${w.task.id}`, bearer(w.bot));
		expect(read.status).toBe(200);
	});
});

describe("WorkspaceDTO.tokenWritesPaused", { timeout: 30_000 }, () => {
	it("is absent without a pause, for everyone", async () => {
		const w = await world();
		for (const client of [w.ana, w.bea.client])
			expect("tokenWritesPaused" in ((await w.meWorkspace(client)) ?? {})).toBe(
				false,
			);
		const one = await w.ana.get<WorkspaceDTO>(`/workspaces/${w.ws.id}`);
		expect("tokenWritesPaused" in one.body).toBe(false);
	});

	it("is absent while the extension that set it is active", async () => {
		const w = await world();
		await w.pause(false);
		expect("tokenWritesPaused" in ((await w.meWorkspace(w.ana)) ?? {})).toBe(
			false,
		);
		const one = await w.ana.get<WorkspaceDTO>(`/workspaces/${w.ws.id}`);
		expect("tokenWritesPaused" in one.body).toBe(false);
	});

	it("is true for its admins once the extension is gone, never for a member or a token", async () => {
		const w = await world();
		await w.pause();
		expect((await w.meWorkspace(w.ana))?.tokenWritesPaused).toBe(true);
		const one = await w.ana.get<WorkspaceDTO>(`/workspaces/${w.ws.id}`);
		expect(one.body.tokenWritesPaused).toBe(true);
		const saved = await w.ana.patch<WorkspaceDTO>(`/workspaces/${w.ws.id}`, {
			name: "Team Two",
		});
		expect(saved.body.tokenWritesPaused).toBe(true);
		expect(
			"tokenWritesPaused" in ((await w.meWorkspace(w.bea.client)) ?? {}),
		).toBe(false);
		const beas = await w.bea.client.get<WorkspaceDTO>(`/workspaces/${w.ws.id}`);
		expect("tokenWritesPaused" in beas.body).toBe(false);
		const own = await mintToken(w.ana, w.ws.id);
		const byToken = await w
			.script()
			.get<WorkspaceDTO>(`/workspaces/${w.ws.id}`, bearer(own.token));
		expect(byToken.status).toBe(200);
		expect("tokenWritesPaused" in byToken.body).toBe(false);
		// Lifted: gone again.
		expect((await w.ana.delete(w.path)).status).toBe(204);
		expect("tokenWritesPaused" in ((await w.meWorkspace(w.ana)) ?? {})).toBe(
			false,
		);
	});
});
