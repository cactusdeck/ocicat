import type { OcicatError } from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { afterCommitIdle } from "../db/tx";
import { appNameOf } from "../extensions";
import { expectDefined, seedSetup } from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { byteStream } from "../testing/importFixtures";
import { mailWorld } from "../testing/mailFixtures";
import { as } from "../testing/taskFixtures";
import { getInstanceAppearance, updateInstanceAppearance } from "./appearance";
import { getImport, readImportFile, uploadImport } from "./imports";
import { getInstance } from "./instance";
import { previewInvitation } from "./invitations";
import { MAIL_TEMPLATES } from "./mailTemplates";
import { loginWithProvider } from "./oauthLogin";

// With an extension that renames the app, what core itself writes (mails,
// errors a person reads, the installation's default name) says that name.
// Without one, everything says "Ocicat" as it always did. No assertion here
// prints a mail or one of its links.

/** What the host plugs for a module whose `appName` is `name`. */
function rename(ctx: TestCtx, name: string) {
	ctx.hooks.brand = { appName: name };
}
/** And for one whose `appName` is "instance". */
function followInstallation(ctx: TestCtx, current: string) {
	ctx.hooks.brand = { appName: current, appNameIsInstallation: true };
}

const messageOf = (p: Promise<unknown>) =>
	p.then(
		() => "",
		(e: unknown) => String((e as OcicatError).text.es),
	);

describe("appNameOf", () => {
	it("is Ocicat without an extension, whatever the installation is called", async () => {
		const ctx = await createTestCtx();
		await seedSetup(ctx);
		expect(appNameOf(ctx)).toBe("Ocicat");
		ctx.hooks.brand = {};
		expect(appNameOf(ctx)).toBe("Ocicat");
	});

	it("is the extension's", async () => {
		const ctx = await createTestCtx();
		rename(ctx, "Acme");
		expect(appNameOf(ctx)).toBe("Acme");
	});

	it("follows the installation's name when it is renamed, after the commit", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		followInstallation(ctx, "Acme");
		await updateInstanceAppearance(ctx, as(user.id), { name: "Taller" });
		await afterCommitIdle(ctx);
		expect(appNameOf(ctx)).toBe("Taller");
	});

	it("a literal name does not follow a rename", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		rename(ctx, "Tablero");
		await updateInstanceAppearance(ctx, as(user.id), { name: "Taller" });
		await afterCommitIdle(ctx);
		expect(appNameOf(ctx)).toBe("Tablero");
	});

	it("follows the name the setup gives", async () => {
		const ctx = await createTestCtx();
		followInstallation(ctx, "Ocicat");
		await seedSetup(ctx, { instanceName: "Taller" });
		await afterCommitIdle(ctx);
		expect(appNameOf(ctx)).toBe("Taller");
	});
});

describe("the installation's default name", () => {
	it("is Ocicat without an extension", async () => {
		const ctx = await createTestCtx();
		expect((await getInstanceAppearance(ctx)).name).toBe("Ocicat");
		expect((await getInstance(ctx)).name).toBe("Ocicat");
	});

	it("is the app's name the extension gives", async () => {
		const ctx = await createTestCtx();
		rename(ctx, "Acme");
		expect((await getInstanceAppearance(ctx)).name).toBe("Acme");
		expect((await getInstance(ctx)).name).toBe("Acme");
	});

	it('stays Ocicat when the app is named after the installation ("instance")', async () => {
		const ctx = await createTestCtx();
		followInstallation(ctx, "Ocicat");
		expect((await getInstance(ctx)).name).toBe("Ocicat");
	});

	it("a name given is the name, whatever the extension says", async () => {
		const ctx = await createTestCtx();
		await seedSetup(ctx, { instanceName: "Taller" });
		rename(ctx, "Acme");
		expect((await getInstance(ctx)).name).toBe("Taller");
	});
});

describe("errors a person reads", () => {
	it("no invitation to sign in with a provider", async () => {
		const ctx = await createTestCtx();
		const identity = {
			provider: "google",
			providerUserId: "g-1",
			email: "luz@example.com",
			emailVerified: true,
			name: "Luz",
		} as Parameters<typeof loginWithProvider>[1];
		expect(await messageOf(loginWithProvider(ctx, identity))).toBe(
			"Pide una invitación a quien administra tu Ocicat",
		);
		rename(ctx, "Acme");
		expect(await messageOf(loginWithProvider(ctx, identity))).toBe(
			"Pide una invitación a quien administra tu Acme",
		);
	});

	it("an invitation that no longer works", async () => {
		const ctx = await createTestCtx();
		expect(await messageOf(previewInvitation(ctx, "inventado"))).toBe(
			"Esta invitación ya no sirve. Pide una nueva a quien administra tu Ocicat.",
		);
		rename(ctx, "Acme");
		expect(await messageOf(previewInvitation(ctx, "inventado"))).toBe(
			"Esta invitación ya no sirve. Pide una nueva a quien administra tu Acme.",
		);
	});

	it("a Jira file with translated columns", async () => {
		const ctx = await createTestCtx();
		const { user, workspace } = await seedSetup(ctx);
		rename(ctx, "Acme");
		const job = await uploadImport(
			ctx,
			as(user.id),
			workspace.id,
			{ source: "jira", fileName: "x.csv" },
			byteStream(
				"Resumen,Clave de incidencia,ID de la incidencia,Estado\nUno,ABC-1,1,Listo\n",
			),
		);
		expect(await readImportFile(ctx, job.id)).toBeNull();
		const error = expectDefined(
			(await getImport(ctx, as(user.id), job.id)).error,
		);
		expect(error.es).toContain("Acme lee la exportación de Jira");
		expect(error.es).not.toContain("Ocicat");
	});
});

describe("the six mails, in Ocicat's own templates", () => {
	/** Everything a mail says but the credit line, which only `mailFooter` changes. */
	const said = (m: { subject: string; html: string; text: string }) =>
		[m.subject, m.html, m.text]
			.join("\n")
			.replaceAll("Enviado con Ocicat", "")
			.replaceAll("Sent with Ocicat", "");

	it.each(
		MAIL_TEMPLATES.flatMap((name) => [
			[name, "es"],
			[name, "en"],
		]) as Array<[(typeof MAIL_TEMPLATES)[number], "es" | "en"]>,
	)("%s (%s) says the app's name", async (name, locale) => {
		const w = await mailWorld(locale);
		const before = said(await w.send[name]());
		rename(w.ctx, "Zeta");
		const after = said(await w.send[name]());
		// Compared, never printed: they carry one-time links.
		expect(after.includes("Ocicat")).toBe(false);
		expect(after.includes("Zeta")).toBe(before.includes("Ocicat"));
		expect(w.ctx.warnings.length).toBe(0);
	});

	it("an invitation says the app's name in its subject", async () => {
		const w = await mailWorld("es");
		rename(w.ctx, "Zeta");
		const m = await w.send.invitation();
		expect(m.subject).toBe("Ana te invitó a Team Acme en Zeta");
	});
});
