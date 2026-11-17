import {
	assertCan,
	getSmtpSettings,
	sendTestMail,
	updateSmtpSettings,
} from "@cactusdeck/pulso-core";
import type { UpdateSmtpSettingsInput } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

/**
 * The installation's outgoing mail (Administración → Correo). Administering,
 * so never with a token (`bearer.ts` keeps these out of its allow-list).
 */
export function mailRoutes({ ctx, limits }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/admin/mail", async (c) =>
		c.json(await getSmtpSettings(ctx, requireActor(c.var.actor))),
	);

	routes.put("/admin/mail", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateSmtpSettings(
				ctx,
				actor,
				await readJson<UpdateSmtpSettingsInput>(c),
			),
		);
	});

	routes.post("/admin/mail/test", async (c) => {
		const actor = requireActor(c.var.actor);
		// Permission first: only an admin's attempts count against the limit.
		await assertCan(ctx, actor, "instance.manage", { type: "instance" });
		if (actor.kind === "user") limits.mailTest.hit(actor.userId);
		return c.json(await sendTestMail(ctx, actor));
	});

	return routes;
}
