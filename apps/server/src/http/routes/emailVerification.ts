import {
	confirmEmailVerification,
	requestEmailVerification,
} from "@cactusdeck/pulso-core";
import type { VerifyEmailInput } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { clientIp } from "../clientIp";
import { type AppEnv, requireActor } from "../session";

/**
 * Proving one's email: asking for the link (session only; `bearer.ts` keeps
 * tokens out) and following it (no session: the link may open anywhere).
 */
export function emailVerificationRoutes({
	ctx,
	config,
	limits,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const ip = (c: Parameters<typeof clientIp>[0]) =>
		clientIp(c, config.trustProxy);

	routes.post("/auth/me/verify-email", async (c) => {
		const actor = requireActor(c.var.actor);
		// The person first: their refused tries do not use up the address.
		if (actor.kind === "user") limits.verifyRequest.hit(`user:${actor.userId}`);
		limits.verifyRequestIp.hit(ip(c));
		return c.json(await requestEmailVerification(ctx, actor));
	});

	routes.post("/auth/verify-email", async (c) => {
		limits.verifyConfirm.hit(ip(c));
		const body = await readJson<Partial<VerifyEmailInput> | null>(c);
		const token = typeof body?.token === "string" ? body.token : "";
		return c.json(await confirmEmailVerification(ctx, token));
	});

	return routes;
}
