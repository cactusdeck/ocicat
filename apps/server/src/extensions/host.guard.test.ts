import {
	type AdminEventHookArgs,
	createTask,
	runTx,
	schema,
	TOKEN_WRITES_PAUSED,
} from "@cactusdeck/pulso-core";
import type { CreatedTokenDTO } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { ask, bootMcp } from "../testing/mcp";
import { sampleExtension } from "./testing/sampleExtension";
import type { HostApi } from "./types";

// `host.workspaces.guardTokenWrites`: the active extension pauses a
// workspace's token writes while it is away. Replacing it by itself never
// pauses anything, and once it is unplugged it can no longer change the pause.

const EN =
	"Token writes are paused in this workspace: the extension that controls them is missing. An admin can resume them in Settings → Agents and MCP.";

async function world() {
	const ext = sampleExtension();
	const w = await bootMcp({}, { extension: ext });
	const { ctx } = w.t;
	const host = (): HostApi => {
		const given = ext.probe.host;
		if (!given) throw new Error("the sample was not set up");
		return given;
	};
	const agent = await w.ana.post<{ id: string }>(
		`/workspaces/${w.ws.id}/agents`,
		{ name: "Bot" },
	);
	expect(agent.status).toBe(201);
	const minted = await w.ana.post<CreatedTokenDTO>(
		`/agents/${agent.body.id}/tokens`,
		{
			workspaceId: w.ws.id,
			name: "Bot",
			scope: "write",
			projectIds: null,
			expiresInDays: null,
		},
	);
	expect(minted.status).toBe(201);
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
	const columns = async () =>
		(
			await ctx.db
				.select({
					guard: schema.workspaces.tokenWriteGuard,
					who: schema.workspaces.tokenWriteGuardWho,
				})
				.from(schema.workspaces)
				.where(eq(schema.workspaces.id, w.ws.id))
		)[0];
	const guard = (who: "agents" | "all" | null, api = host()) =>
		runTx(ctx, (tx) =>
			api.workspaces.guardTokenWrites(tx, w.admin, w.ws.id, who),
		);
	const locale = (value: "es" | "en") =>
		ctx.db
			.update(schema.users)
			.set({ locale: value })
			.where(eq(schema.users.id, agent.body.id));
	return {
		...w,
		ext,
		host,
		agentId: agent.body.id,
		token: minted.body.token,
		task,
		events,
		columns,
		guard,
		locale,
	};
}

describe("host.workspaces.guardTokenWrites", { timeout: 30_000 }, () => {
	it("inside runTx it sets the pause with the extension's id and tells the listeners", async () => {
		const w = await world();
		await w.guard("agents");
		expect(await w.columns()).toEqual({ guard: "sample", who: "agents" });
		expect(w.events.at(-1)).toEqual({
			kind: "settings.changed",
			workspaceId: w.ws.id,
			projectId: null,
			targetId: w.ws.id,
			data: { writePause: "agents" },
		});
		// While the sample is the active one, the agent writes.
		const client = await w.connect(w.token);
		const done = await ask(client, "update_issue", {
			issue: w.task.ref,
			title: "Carries on",
		});
		expect(done.isError, done.text).toBe(false);
		await w.guard(null);
		expect(await w.columns()).toEqual({ guard: null, who: null });
		expect(w.events.at(-1)?.data).toEqual({ writePause: null });
	});

	it("deactivating leaves extensionId null and the agent's token only reads", async () => {
		const w = await world();
		await w.guard("agents");
		expect(w.t.ctx.hooks.extensionId).toBe("sample");
		await w.t.extensions.deactivate();
		expect(w.t.ctx.hooks.extensionId).toBeNull();
		const client = await w.connect(w.token);
		await w.locale("es");
		const es = await ask(client, "update_issue", {
			issue: w.task.ref,
			title: "No",
		});
		expect(es.isError).toBe(true);
		expect(es.text).toBe(`Sin permiso: ${TOKEN_WRITES_PAUSED.es}`);
		await w.locale("en");
		const en = await ask(client, "add_comment", {
			issue: w.task.ref,
			body: "No",
		});
		expect(en.isError).toBe(true);
		expect(en.text).toBe(`Not allowed: ${EN}`);
		const read = await ask(client, "get_issue", { issue: w.task.ref });
		expect(read.isError, read.text).toBe(false);
	});

	it("a batch create under the pause is refused in the agent's language, headline and body alike", async () => {
		const w = await world();
		await w.guard("agents");
		await w.t.extensions.deactivate();
		const client = await w.connect(w.token);
		const args = { issues: [{ project: "OPN", title: "No" }] };
		await w.locale("es");
		const es = await ask(client, "create_issue", args);
		expect(es.isError).toBe(true);
		expect(es.text.split("\n")[0]).toBe(
			`Sin permiso: ${TOKEN_WRITES_PAUSED.es}`,
		);
		await w.locale("en");
		const en = await ask(client, "create_issue", args);
		expect(en.isError).toBe(true);
		expect(en.text.split("\n")[0]).toBe(`Not allowed: ${EN}`);
	});

	it("a replacement by the same id never pauses a call in flight", async () => {
		const w = await world();
		await w.guard("agents");
		const client = await w.connect(w.token);
		let stop = false;
		const replies: { isError: boolean; text: string }[] = [];
		const loop = (async () => {
			let n = 0;
			while (!stop) {
				n++;
				replies.push(
					await ask(client, "update_issue", {
						issue: w.task.ref,
						title: `Round ${n}`,
					}),
				);
			}
		})();
		// Let a few calls through before and after.
		while (replies.length < 3) await new Promise((r) => setTimeout(r, 5));
		const status = await w.t.extensions.activate(
			sampleExtension({ version: "1.0.1" }),
		);
		expect(status).toMatchObject({ state: "active", version: "1.0.1" });
		const after = replies.length;
		while (replies.length < after + 3)
			await new Promise((r) => setTimeout(r, 5));
		stop = true;
		await loop;
		const paused = replies.filter((r) =>
			r.text.includes(TOKEN_WRITES_PAUSED.es),
		);
		expect(paused.length).toBe(0);
		expect(replies.filter((r) => r.isError).map((r) => r.text)).toEqual([]);
		expect(w.t.ctx.hooks.extensionId).toBe("sample");
	});

	it("once unplugged it rejects at once, also outside a transaction", async () => {
		const w = await world();
		const old = w.host();
		await expect(
			old.workspaces.guardTokenWrites(
				w.t.ctx.db as never,
				w.admin,
				w.ws.id,
				"agents",
			),
		).rejects.toThrow("runTx");
		await w.t.extensions.deactivate();
		await expect(w.guard("agents", old)).rejects.toMatchObject({
			code: "conflict",
		});
		expect(await w.columns()).toEqual({ guard: null, who: null });
	});

	it("refuses a `who` it does not know", async () => {
		const w = await world();
		await expect(w.guard("everyone" as "all")).rejects.toMatchObject({
			code: "validation",
		});
	});
});
