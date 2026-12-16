import {
	appNameOf,
	changePassword,
	confirmPasswordReset,
	getMe,
	login,
	logout,
	requestPasswordReset,
	setup,
	updateProfile,
} from "@ocicat/core";
import {
	type ChangePasswordInput,
	type LoginInput,
	normalizeEmail,
	OcicatError,
	type ResetConfirmInput,
	type ResetRequestInput,
	type SetupInput,
	type UpdateProfileInput,
} from "@ocicat/shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { clientIp } from "../clientIp";
import { networkOf } from "../limits";
import {
	type AppEnv,
	clearSessionCookie,
	requireActor,
	setSessionCookie,
} from "../session";

export function authRoutes({
	ctx,
	config,
	limits,
	setupGate,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const ip = (c: Parameters<typeof clientIp>[0]) =>
		clientIp(c, config.trustProxy);

	// Bounded per-email key: a hash of at most 320 characters, never the raw
	// (attacker-sized) string. A non-string email falls into the per-IP bucket.
	async function loginKeys(body: LoginInput | null, address: string) {
		const email: unknown = body?.email;
		const account =
			typeof email === "string"
				? await ctx.sha256(normalizeEmail(email).slice(0, 320))
				: "";
		return { pair: `${account}|${address}`, account };
	}

	routes.post("/setup", async (c) => {
		limits.setup.hit(ip(c));
		const body = await readJson<unknown>(c);
		const fields =
			typeof body === "object" && body !== null && !Array.isArray(body)
				? (body as Record<string, unknown>)
				: null;
		// Before anything else: whoever reaches a fresh public instance first
		// must not be able to claim it without the link printed in the console.
		if (setupGate.required() && !setupGate.verify(fields?.setupToken))
			throw new OcicatError("setup_token_required", {
				es: `Para configurar ${appNameOf(ctx)} usa el enlace que aparece en la consola del servidor`,
				en: `To set up ${appNameOf(ctx)} use the link shown in the server console`,
			});
		if (fields) delete fields.setupToken;
		const { sessionToken, ...result } = await setup(ctx, body as SetupInput);
		setupGate.close();
		setSessionCookie(c, config, sessionToken);
		return c.json(result, 201);
	});

	routes.post("/auth/login", async (c) => {
		const body = await readJson<LoginInput>(c);
		// Counted up front so concurrent guesses cannot slip past the limit.
		const address = ip(c);
		const { pair, account } = await loginKeys(body, address);
		limits.loginIp.hit(address);
		const network = networkOf(address);
		let counted = false;
		try {
			// Past its network's share of counters, a pair is let through
			// uncounted. The per-account limit counts the attempt then, even from a
			// network the account signed in from (otherwise exempt from it).
			const pairCounted = limits.login.hit(pair);
			counted =
				account !== "" &&
				(!pairCounted || !limits.loginKnown.knows(account, network));
			try {
				if (counted) limits.loginAccount.hit(account);
			} catch (e) {
				limits.login.forgive(pair);
				throw e;
			}
		} catch (e) {
			// Refused before any password was checked: the address keeps its budget.
			limits.loginIp.forgive(address);
			throw e;
		}
		const { sessionToken, user } = await login(ctx, body, {
			userAgent: c.req.header("user-agent") ?? "",
		});
		limits.login.clear(pair);
		// Only this success is given back: the failures of others keep counting.
		if (counted) limits.loginAccount.forgive(account);
		if (account !== "") limits.loginKnown.remember(account, network);
		limits.loginIp.forgive(address);
		// The cookie is about to be replaced: the session it pointed at must not outlive it.
		if (c.var.actor) await logout(ctx, c.var.actor);
		setSessionCookie(c, config, sessionToken);
		return c.json(user);
	});

	routes.post("/auth/logout", async (c) => {
		const actor = c.var.actor;
		if (actor) await logout(ctx, actor);
		clearSessionCookie(c, config);
		return c.body(null, 204);
	});

	routes.get("/auth/me", async (c) =>
		c.json(await getMe(ctx, requireActor(c.var.actor))),
	);

	routes.patch("/auth/me", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateProfile(ctx, actor, await readJson<UpdateProfileInput>(c)),
		);
	});

	routes.post("/auth/password", async (c) => {
		const actor = requireActor(c.var.actor);
		if (actor.kind === "user") limits.passwordChange.hit(actor.userId);
		await changePassword(ctx, actor, await readJson<ChangePasswordInput>(c));
		return c.body(null, 204);
	});

	routes.post("/auth/password-reset/request", async (c) => {
		limits.resetRequest.hit(ip(c));
		await requestPasswordReset(ctx, await readJson<ResetRequestInput>(c));
		return c.body(null, 204);
	});

	routes.post("/auth/password-reset/confirm", async (c) => {
		limits.resetConfirm.hit(ip(c));
		await confirmPasswordReset(ctx, await readJson<ResetConfirmInput>(c));
		return c.body(null, 204);
	});

	return routes;
}
