import { createTask, revokeToken, schema } from "@cactusdeck/pulso-core";
import { z } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
	type SampleOptions,
	sampleExtension,
} from "../extensions/testing/sampleExtension";
import type { BeforeTool, ExtensionTool, HostApi } from "../extensions/types";
import { mintToken } from "../testing/bearer";
import { ask, bootMcp } from "../testing/mcp";
import { deferred } from "../testing/shutdown";

// A module was awaited: the token is looked at again before anything runs.

async function world(parts: SampleOptions["parts"]) {
	const ext = sampleExtension({ parts });
	const r = await bootMcp({}, { extension: ext });
	const task = await createTask(r.t.ctx, r.admin, {
		projectId: r.open.id,
		title: "T",
	});
	const token = await mintToken(r.ana, r.ws.id);
	const client = await r.connect(token.token);
	const ends = {
		revoked: () =>
			revokeToken(r.t.ctx, { ...r.admin, sessionId: "s" }, token.id),
		expired: () =>
			r.t.ctx.db
				.update(schema.apiTokens)
				.set({ expiresAt: r.t.ctx.now() })
				.where(eq(schema.apiTokens.id, token.id)),
	};
	const comments = () => r.t.ctx.db.select().from(schema.comments);
	return { ...r, ext, task, token, client, ends, comments };
}

const PATHS = {
	"Community's tool": (_taskId: string) => ({
		name: "add_comment",
		args: { issue: "OPN-1", body: "no" },
	}),
	"the extension's tool": (taskId: string) => ({
		name: "sample_note",
		args: { taskId, text: "no" },
	}),
};

describe.each(Object.entries(PATHS))("%s", { timeout: 20_000 }, (_name, of) => {
	it.each(["revoked", "expired"] as const)(
		"does not run when the token was %s while beforeTool waited",
		async (how) => {
			const entered = deferred();
			const gate = deferred();
			const beforeTool: BeforeTool = async () => {
				entered.resolve();
				await gate.promise;
				return { proceed: true };
			};
			const w = await world({ beforeTool });
			const { name, args } = of(w.task.id);
			const answer = ask(w.client, name, args);
			await entered.promise;
			await w.ends[how]();
			gate.resolve();
			const res = await answer;
			expect(res.isError).toBe(true);
			expect(res.text).toContain("Sin sesión válida");
			expect(await w.comments()).toEqual([]);
		},
	);

	it("runs as before when the token still works", async () => {
		const w = await world({ beforeTool: async () => ({ proceed: true }) });
		const { name, args } = of(w.task.id);
		expect((await ask(w.client, name, args)).isError).toBe(false);
		expect(await w.comments()).toHaveLength(1);
	});
});

describe("a module schema that waits", { timeout: 20_000 }, () => {
	async function slowSchema() {
		const entered = deferred();
		const gate = deferred();
		let ran = 0;
		const tools: ExtensionTool[] = [
			{
				name: "slow",
				description: "Its schema waits.",
				input: z.object({}).refine(async () => {
					entered.resolve();
					await gate.promise;
					return true;
				}),
				write: true,
				run: async () => {
					ran++;
					return { content: [{ type: "text", text: "corrió" }] };
				},
			},
		];
		const w = await world({ tools });
		return { ...w, entered, gate, ran: () => ran };
	}

	it.each(["revoked", "expired"] as const)(
		"a token %s meanwhile: the tool does not run",
		async (how) => {
			const w = await slowSchema();
			const answer = ask(w.client, "sample_slow");
			await w.entered.promise;
			await w.ends[how]();
			w.gate.resolve();
			expect((await answer).text).toContain("Sin sesión válida");
			expect(w.ran()).toBe(0);
		},
	);

	it.each(["revoked", "expired"] as const)(
		"a token %s meanwhile: host.mcp.run does not run it either",
		async (how) => {
			const w = await slowSchema();
			const held = {
				kind: "user",
				userId: w.admin.userId,
				via: "mcp",
				token: {
					id: w.token.id,
					workspaceId: w.ws.id,
					scope: "write",
					projectIds: null,
					clientName: null,
				},
			} as const;
			const host = w.ext.probe.host as HostApi;
			const answer = host.mcp.run("sample_slow", {}, held);
			await w.entered.promise;
			await w.ends[how]();
			w.gate.resolve();
			expect((await answer).isError).toBe(true);
			expect(w.ran()).toBe(0);
		},
	);
});

describe("what it costs", () => {
	it("no query more without a module to wait for, one with a hook", async () => {
		const reads = async (parts: SampleOptions["parts"] | null) => {
			const ext = parts === null ? null : sampleExtension({ parts });
			const r = await bootMcp({}, ext ? { extension: ext } : {});
			const token = await mintToken(r.ana, r.ws.id);
			const client = await r.connect(token.token);
			// The first call also reads what later ones find remembered.
			await ask(client, "list_projects");
			const select = vi.spyOn(r.t.ctx.db, "select");
			await ask(client, "list_projects");
			const count = select.mock.calls.length;
			select.mockRestore();
			return count;
		};
		const plain = await reads(null);
		expect(await reads({ policy: undefined })).toBe(plain);
		expect(
			await reads({
				policy: undefined,
				beforeTool: async () => ({ proceed: true }),
			}),
		).toBe(plain + 1);
	});
});
