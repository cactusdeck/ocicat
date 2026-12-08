import { PulsoError } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { instanceSettings, memberships, users, workspaces } from "../db/schema";
import { seedSetup } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import {
	claimInstallationId,
	getInstance,
	hasPeople,
	installationId,
	setup,
} from "./instance";

const input = {
	instanceName: "Acme",
	workspaceName: "Equipo Acme",
	name: "Ana",
	email: " Ana@Equipo.com ",
	password: "correct horse battery",
};

describe("getInstance", () => {
	it("reports defaults before setup", async () => {
		const ctx = await createTestCtx({
			providers: { google: true, github: false },
			mailer: null,
		});
		expect(await getInstance(ctx)).toEqual({
			name: "Pulso",
			setupDone: false,
			version: "0.0.0-test",
			apiVersion: 1,
			auth: { password: true, google: true, github: false, methods: [] },
			extension: null,
			branding: { showPoweredBy: true, appName: "Pulso", mcpName: "pulso" },
			mail: false,
			setupTokenRequired: false,
			timeZone: "UTC",
		});
	});
});

describe("getInstance: mail", () => {
	it("follows the mailer's configuration in force, not its mere presence", async () => {
		let configured = false;
		const ctx = await createTestCtx({
			mailer: { send: async () => {}, ready: async () => configured },
		});
		expect((await getInstance(ctx)).mail).toBe(false);
		configured = true;
		expect((await getInstance(ctx)).mail).toBe(true);
	});
});

describe("setup", () => {
	it("creates the instance, admin, workspace and membership", async () => {
		const ctx = await createTestCtx();
		const r = await setup(ctx, input);
		expect(r.user).toMatchObject({
			email: "ana@equipo.com",
			isInstanceAdmin: true,
			kind: "person",
		});
		expect(r.workspace.slug).toBe("equipo-acme");
		expect(r.sessionToken).toBeTruthy();
		const info = await getInstance(ctx);
		expect(info).toMatchObject({ setupDone: true, name: "Acme", mail: true });
		const [m] = await ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.userId, r.user.id));
		expect(m).toMatchObject({ workspaceId: r.workspace.id, role: "admin" });
	});

	it("stores the locale of the screen used, and defaults to en", async () => {
		const es = await createTestCtx();
		const r = await setup(es, { ...input, locale: "es" });
		expect(r.user.locale).toBe("es");
		const en = await createTestCtx();
		expect((await setup(en, input)).user.locale).toBe("en");
	});

	it("falls back to 'equipo' when the name slugifies to an id", async () => {
		const ctx = await createTestCtx();
		const r = await setup(ctx, {
			...input,
			locale: "es",
			workspaceName: "12345678 1234 1234 1234 123456789012",
		});
		expect(r.workspace.slug).toBe("equipo");
	});

	it("rejects a second setup without creating another user", async () => {
		const ctx = await createTestCtx();
		await setup(ctx, input);
		await expect(
			setup(ctx, { ...input, email: "otra@equipo.com" }),
		).rejects.toMatchObject({ code: "conflict" });
		expect(await ctx.db.select().from(users)).toHaveLength(1);
		expect(await ctx.db.select().from(workspaces)).toHaveLength(1);
	});

	it("lets exactly one of two concurrent setups win; the loser is a conflict", async () => {
		const ctx = await createTestCtx();
		const results = await Promise.allSettled([
			setup(ctx, input),
			setup(ctx, { ...input, email: "otra@equipo.com" }),
		]);
		const ok = results.filter((r) => r.status === "fulfilled");
		const bad = results.filter((r) => r.status === "rejected");
		expect(ok).toHaveLength(1);
		expect(bad).toHaveLength(1);
		const reason = (bad[0] as PromiseRejectedResult).reason;
		expect(reason).toBeInstanceOf(PulsoError);
		expect(reason.code).toBe("conflict");
		expect(await ctx.db.select().from(users)).toHaveLength(1);
	});

	it("conflicts when the setup_done claim already exists, creating nothing", async () => {
		const ctx = await createTestCtx();
		await ctx.db
			.insert(instanceSettings)
			.values({ key: "setup_done", value: "true" });
		await expect(setup(ctx, input)).rejects.toMatchObject({
			code: "conflict",
		});
		expect(await ctx.db.select().from(users)).toHaveLength(0);
	});

	it("falls back to 'equipo' when the name has no usable slug", async () => {
		const ctx = await createTestCtx();
		const r = await setup(ctx, { ...input, locale: "es", workspaceName: "!!" });
		expect(r.workspace.slug).toBe("equipo");
	});

	it("falls back to 'team' when nobody chose a language", async () => {
		const ctx = await createTestCtx();
		const r = await setup(ctx, { ...input, workspaceName: "!!" });
		expect(r.workspace.slug).toBe("team");
	});

	it("rejects invalid input as validation", async () => {
		const ctx = await createTestCtx();
		await expect(
			setup(ctx, { ...input, password: "short" }),
		).rejects.toMatchObject({ code: "validation" });
		expect((await getInstance(ctx)).setupDone).toBe(false);
	});

	it("seedSetup fixture works", async () => {
		const ctx = await createTestCtx();
		const r = await seedSetup(ctx);
		expect(r.user.email).toBe("ana@equipo.com");
	});
});

describe("installation id", () => {
	it("a new database has none; the first claim stays, a second one changes nothing", async () => {
		const ctx = await createTestCtx();
		expect(await installationId(ctx)).toBeNull();
		const first = crypto.randomUUID();
		expect(await claimInstallationId(ctx, first)).toBe(first);
		expect(await claimInstallationId(ctx, crypto.randomUUID())).toBe(first);
		expect(await installationId(ctx)).toBe(first);
	});
});

describe("hasPeople", () => {
	it("is false in a new database and true once someone is in it", async () => {
		const ctx = await createTestCtx();
		expect(await hasPeople(ctx)).toBe(false);
		await setup(ctx, {
			instanceName: "Pulso",
			name: "Ana",
			email: "ana@example.com",
			password: "una-clave-larga-123",
			workspaceName: "Equipo",
		});
		expect(await hasPeople(ctx)).toBe(true);
	});
});
