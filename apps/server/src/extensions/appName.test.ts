import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createComment, createTask } from "@cactusdeck/pulso-core";
import { InstanceDTO, PulsoJson, z } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { createDiskFileStore } from "../adapters/files";
import { todayIn } from "../cycleJobs";
import { tempDir } from "../testing";
import { mintToken } from "../testing/bearer";
import { makeTestApp, SETUP_BODY } from "../testing/client";
import { bootMcp, call } from "../testing/mcp";
import { bootWork } from "../testing/work";
import { sampleExtension } from "./testing/sampleExtension";
import type { BrandParts } from "./types";

// What the server itself says a person reads, with the app renamed by an
// extension, and the same as always without one.

type ErrorBody = { error: { code: string; message: string } };

/** The sample with exactly this brand, and its other parts. */
const branded = (brand: BrandParts, parts: Record<string, unknown> = {}) =>
	sampleExtension({ parts: { ...parts, brand } });

describe("the installation's default name", () => {
	it("is Pulso without an extension, and the extension's app name with one", async () => {
		const t = await makeTestApp();
		const anon = t.client({ origin: null });
		const name = async () =>
			InstanceDTO.parse((await anon.get("/instance")).body).name;
		await expect(name()).resolves.toBe("Pulso");
		await t.extensions.activate(branded({ appName: "Acme" }));
		await expect(name()).resolves.toBe("Acme");
		const doc = PulsoJson.parse(
			(await anon.get("/.well-known/pulso.json")).body,
		);
		expect(doc.name).toBe("Acme");
		await t.extensions.deactivate();
		await expect(name()).resolves.toBe("Pulso");
	});

	it('named after the installation ("instance"), it is its name from the start', async () => {
		const w = await bootWork();
		await w.t.extensions.activate(branded({ appName: "instance" }));
		w.t.intake.refuseNew();
		const res = await w.ana.get<ErrorBody>("/instance");
		expect(res.body.error.message).toBe(
			`${SETUP_BODY.instanceName} se está cerrando`,
		);
	});

	it('named after the installation ("instance"), it follows its renames', async () => {
		const w = await bootWork();
		await w.t.extensions.activate(branded({ appName: "instance" }));
		await w.ana.patch("/admin/appearance", { name: "Taller" });
		w.t.intake.refuseNew();
		const res = await w.ana.get<ErrorBody>("/instance");
		expect(res.status).toBe(503);
		expect(res.body.error.message).toBe("Taller se está cerrando");
	});
});

describe("errors the server answers", () => {
	it("closing", async () => {
		const t = await makeTestApp();
		const anon = t.client({ origin: null, lang: "es" });
		t.intake.refuseNew();
		const plain = await anon.get<ErrorBody>("/instance");
		expect(plain.body.error.message).toBe("Pulso se está cerrando");
		const u = await makeTestApp();
		await u.extensions.activate(branded({ appName: "Acme" }));
		u.intake.refuseNew();
		const res = await u
			.client({ origin: null, lang: "es" })
			.get<ErrorBody>("/instance");
		expect(res.body.error.message).toBe("Acme se está cerrando");
	});

	it("the setup's missing link", async () => {
		for (const [appName, said] of [
			[undefined, "Pulso"],
			["Acme", "Acme"],
		] as const) {
			const t = await makeTestApp({}, { setupToken: "un-token-de-prueba" });
			if (appName) await t.extensions.activate(branded({ appName }));
			const res = await t
				.client({ lang: "es" })
				.post<ErrorBody>("/setup", SETUP_BODY);
			expect(res.body.error.message).toBe(
				`Para configurar ${said} usa el enlace que aparece en la consola del servidor`,
			);
		}
	});

	it("a webhook to the server itself", async () => {
		for (const [appName, said] of [
			[undefined, "Pulso"],
			["Acme", "Acme"],
		] as const) {
			const w = await bootWork();
			if (appName) await w.t.extensions.activate(branded({ appName }));
			const res = await w.ana.post<ErrorBody>(
				`/workspaces/${w.ws.id}/webhooks`,
				{ url: "https://pulso.test/hook", events: ["task.created"] },
			);
			expect(res.status).toBe(422);
			expect(res.body.error.message).toBe(
				`Esa dirección es el propio servidor de ${said}`,
			);
		}
	});

	it("a full disk", async () => {
		for (const [name, said] of [
			[undefined, "Pulso"],
			["Acme", "Acme"],
		] as const) {
			const files = createDiskFileStore(join(tempDir(), "files"), {
				freeBytes: async () => 0,
				...(name ? { appName: () => name } : {}),
			});
			await expect(
				files.put(randomUUID(), new Uint8Array(1)),
			).rejects.toMatchObject({
				code: "storage_full",
				text: {
					es: `El servidor se está quedando sin espacio en disco y no puede guardar más archivos. Avisa a quien administra ${said}.`,
				},
			});
		}
	});

	it("the OAuth error page", async () => {
		for (const [appName, title] of [
			[undefined, "<title>Pulso</title>"],
			["Acme & <Co>", "<title>Acme &amp; &lt;Co&gt;</title>"],
		] as const) {
			const t = await makeTestApp();
			if (appName) await t.extensions.activate(branded({ appName }));
			const res = await t.client().get("/oauth/authorize");
			expect(res.status).toBe(400);
			expect(res.text).toContain(title);
		}
	});
});

describe("export file names", () => {
	it("follow the app's name", async () => {
		const w = await bootWork();
		const day = todayIn(w.t.config.timeZone, w.t.ctx.now());
		const disposition = async () =>
			(await w.ana.get(`/workspaces/${w.ws.id}/export.json`)).res.headers.get(
				"content-disposition",
			);
		expect(await disposition()).toBe(
			`attachment; filename="pulso-${w.ws.slug}-${day}.json"`,
		);
		await w.t.extensions.activate(branded({ appName: "Acme Tablero" }));
		expect(await disposition()).toBe(
			`attachment; filename="acme-tablero-${w.ws.slug}-${day}.json"`,
		);
		await w.t.extensions.activate(branded({ appName: "Пульс" }));
		expect(await disposition()).toBe(
			`attachment; filename="${w.ws.slug}-${day}.json"`,
		);
	});
});

describe("the MCP server", () => {
	async function agent(brand?: BrandParts) {
		const tools = [
			{
				name: "broken",
				description: "Always fails.",
				input: z.object({}),
				write: false,
				run: async () => {
					throw new Error("roto a propósito");
				},
			},
		];
		const r = await bootMcp(
			{},
			{ extension: sampleExtension({ parts: { brand, tools } }) },
		);
		const { token } = await mintToken(r.ana, r.ws.id, { scope: "write" });
		const client = await r.connect(token);
		return { r, client };
	}

	it.each([
		[undefined, "Pulso"],
		[{ appName: "Acme" }, "Acme"],
	] as const)("speaks of the app (%j)", async (brand, said) => {
		const { r, client } = await agent(brand);
		expect(
			client.getInstructions()?.startsWith(`${said} is a project board.`),
		).toBe(true);
		const failed = await call(client, "sample_broken");
		expect(failed.text).toBe(
			`Error inesperado. Inténtalo de nuevo; si sigue fallando, avisa a la persona que administra ${said}.`,
		);
		const task = await createTask(r.t.ctx, r.admin, {
			projectId: r.open.id,
			title: "Con comentario largo",
		});
		await createComment(r.t.ctx, r.admin, task.id, { body: "x".repeat(3000) });
		const full = await call(client, "get_issue", {
			issue: task.ref,
			detail: "full",
		});
		const comments = full.data.comments as Array<{ body: string }>;
		expect(comments[0]?.body).toContain(`la web de ${said}`);
		expect(comments[0]?.body).not.toContain(
			said === "Pulso" ? "Acme" : "Pulso",
		);
	});
});
