import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Actor,
	createAgent,
	createTask,
	setAgentWebhook,
	updateTask,
	webhookDeliveries,
} from "@cactusdeck/pulso-core";
import { afterEach, describe, expect, it } from "vitest";
import { bootWork } from "./testing/work";
import { createWebhookRunner } from "./webhooks";

const NAME = "hook.pulso-test.example";

let dir = "";
let server: Server | undefined;
afterEach(async () => {
	if (server) {
		server.closeAllConnections();
		await new Promise<void>((r) => server?.close(() => r()));
		server = undefined;
	}
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = "";
});

/** A certificate for `NAME` that signs itself: the test hands it to the runner as the only CA. */
function certificate() {
	dir = mkdtempSync(join(tmpdir(), "pulso-sni-"));
	const key = join(dir, "key.pem");
	const cert = join(dir, "cert.pem");
	execFileSync(
		"openssl",
		[
			...[
				"req",
				"-x509",
				"-newkey",
				"ec",
				"-pkeyopt",
				"ec_paramgen_curve:prime256v1",
			],
			...["-nodes", "-days", "2", "-subj", `/CN=${NAME}`],
			...["-addext", `subjectAltName=DNS:${NAME}`],
			...["-keyout", key, "-out", cert],
		],
		{ stdio: "ignore" },
	);
	return { key: readFileSync(key), cert: readFileSync(cert) };
}

describe("a webhook to a name that resolves to a private address", () => {
	it("connects to the checked IP but speaks TLS and HTTP for the NAME (SNI and Host), not the IP", async () => {
		const pems = certificate();
		const sni: (string | false | null)[] = [];
		const hosts: IncomingHttpHeaders["host"][] = [];
		server = createServer({ ...pems }, (req, res) => {
			hosts.push(req.headers.host);
			res.writeHead(204).end();
		});
		server.on("secureConnection", (socket) => sni.push(socket.servername));
		await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
		const port = (server.address() as AddressInfo).port;

		const w = await bootWork();
		const ctx = w.t.ctx;
		const actor: Actor = {
			kind: "user",
			userId: w.admin.userId,
			via: "web",
			sessionId: "sess",
		};
		const agent = await createAgent(ctx, actor, {
			workspaceId: w.ws.id,
			name: "Bot",
		});
		await setAgentWebhook(ctx, actor, agent.id, {
			url: `https://${NAME}:${port}/hook`,
			allowPrivate: true,
		});
		const task = await createTask(ctx, actor, {
			projectId: w.open.id,
			title: "Tarea",
		});
		await updateTask(ctx, actor, task.id, { addAssigneeIds: [agent.id] });

		const lookedUp: string[] = [];
		const runner = createWebhookRunner({
			ctx,
			isSelf: () => false,
			// The name "resolves" to loopback; with the private mark that is allowed.
			lookup: async (host) => {
				lookedUp.push(host);
				return ["127.0.0.1"];
			},
			ca: pems.cert,
			log: () => {},
		});
		expect(await runner.tick()).toBe(1);

		const [row] = await ctx.db.select().from(webhookDeliveries);
		expect(row?.state).toBe("done");
		expect(lookedUp).toContain(NAME);
		expect(sni).toEqual([NAME]);
		expect(hosts).toEqual([`${NAME}:${port}`]);
	});
});
