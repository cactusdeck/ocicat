import { createHmac, timingSafeEqual } from "node:crypto";
import {
	createGithubIntegration,
	deleteGithubIntegration,
	githubSecretFor,
	handleGithubEvent,
	listGithubIntegrations,
	rotateGithubSecret,
	updateGithubIntegration,
} from "@ocicat/core";
import {
	type CreateGithubIntegrationInput,
	GITHUB_EVENT_MAX_BYTES,
	OcicatError,
	type UpdateGithubIntegrationInput,
} from "@ocicat/shared";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { RouteDeps } from "../app";
import { readBytes, readJson, tooLarge } from "../body";
import { clientIp } from "../clientIp";
import { errorIn } from "../errors";
import { type AppEnv, requireActor } from "../session";

/** A body must arrive in this time; GitHub sends it at once. */
const BODY_DEADLINE_MS = 10_000;
const SIGNATURE = /^sha256=([0-9a-f]{64})$/;
const DELIVERY_ID_MAX = 200;

/** Whether `header` is GitHub's `X-Hub-Signature-256` of `body` with `secret`, compared in constant time. */
function signedBy(
	secret: string,
	body: Uint8Array,
	header: string | undefined,
): boolean {
	const m = SIGNATURE.exec(header ?? "");
	if (!m?.[1]) return false;
	const expected = createHmac("sha256", secret).update(body).digest();
	const given = Buffer.from(m[1], "hex");
	return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * GitHub (Integraciones → GitHub). The events address is public: no session,
 * no Origin; GitHub's signature with the integration's secret is the only
 * proof, checked over the raw bytes before the body is read as JSON. A bad
 * signature and an unknown integration get the same 404 status and body, but
 * not in the same time: an unknown id (or a missing or malformed signature) is
 * answered at once, while a well-formed signature for an existing integration
 * waits for the body (up to 10 s and 1 MB, else 408 or 413) before its HMAC is
 * checked. Integration ids are random, so the difference tells nothing useful.
 * Only rejections (404, 413) count toward the per-IP limit, and those that
 * need no body are made before it is read: a signed delivery is never limited.
 * Managing integrations is for an admin of the workspace with a browser
 * session (tokens are outside the bearer allow-list, and core refuses them
 * too).
 */
export function githubRoutes({ ctx, config, limits }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	const rejected = (c: Context<AppEnv>) => {
		limits.githubHook.hit(clientIp(c, config.trustProxy));
	};
	const notFound = (c: Context<AppEnv>) => {
		rejected(c);
		return errorIn(c, 404, "not_found", {
			es: "No encontramos esa integración",
			en: "We could not find that integration",
		});
	};

	routes.post("/integrations/github/:id/events", async (c) => {
		// The cheap refusals come first and count at once, so an address over the
		// limit costs no body read, no decryption and no HMAC: a declared size
		// over the limit, a missing or malformed signature, an unknown id.
		const declared = Number(c.req.header("content-length"));
		if (Number.isInteger(declared) && declared > GITHUB_EVENT_MAX_BYTES) {
			rejected(c);
			throw tooLarge();
		}
		const signature = c.req.header("x-hub-signature-256");
		if (!SIGNATURE.test(signature ?? "")) return notFound(c);
		const id = c.req.param("id");
		const found = await githubSecretFor(ctx, id);
		if (!found) return notFound(c);
		let bytes: Uint8Array;
		try {
			bytes = await readBytes(c, GITHUB_EVENT_MAX_BYTES, BODY_DEADLINE_MS);
		} catch (e) {
			if (e instanceof HTTPException && e.status === 413) rejected(c);
			throw e;
		}
		let secret: string;
		try {
			secret = await ctx.secrets.decrypt(found.secretEnc);
		} catch {
			ctx.log.warn(
				`[ocicat] the GitHub integration ${id} has a secret this installation cannot read: it must be rotated`,
			);
			return notFound(c);
		}
		if (!signedBy(secret, bytes, signature)) return notFound(c);

		let payload: unknown;
		try {
			payload = JSON.parse(new TextDecoder().decode(bytes));
		} catch {
			return errorIn(c, 400, "validation", {
				es: "El cuerpo no es JSON: en GitHub elige el tipo de contenido application/json",
				en: "The body is not JSON: in GitHub choose the content type application/json",
			});
		}
		const event = c.req.header("x-github-event");
		if (event !== "pull_request" && event !== "push" && event !== "ping")
			return c.body(null, 204);
		const delivery = c.req.header("x-github-delivery") ?? "";
		if (
			event !== "ping" &&
			(delivery === "" || delivery.length > DELIVERY_ID_MAX)
		)
			return errorIn(
				c,
				400,
				"validation",
				{
					es: "Falta la cabecera X-GitHub-Delivery",
					en: "The X-GitHub-Delivery header is missing",
				},
				{ field: "x-github-delivery" },
			);
		let result: { linked: number; moved: number };
		try {
			result = await handleGithubEvent(ctx, id, event, delivery, payload);
		} catch (e) {
			// Disconnected while the event was arriving: the same answer as an unknown id.
			if (e instanceof OcicatError && e.code === "not_found")
				return notFound(c);
			throw e;
		}
		if (event === "ping") return c.body(null, 204);
		return c.json(result);
	});

	routes.get("/workspaces/:ws/integrations/github", async (c) =>
		c.json(
			await listGithubIntegrations(
				ctx,
				requireActor(c.var.actor),
				c.req.param("ws"),
			),
		),
	);

	routes.post("/workspaces/:ws/integrations/github", async (c) => {
		const actor = requireActor(c.var.actor);
		const made = await createGithubIntegration(
			ctx,
			actor,
			c.req.param("ws"),
			await readJson<CreateGithubIntegrationInput>(c),
		);
		return c.json(made, 201);
	});

	routes.patch("/integrations/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateGithubIntegration(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateGithubIntegrationInput>(c),
			),
		);
	});

	routes.delete("/integrations/:id", async (c) => {
		await deleteGithubIntegration(
			ctx,
			requireActor(c.var.actor),
			c.req.param("id"),
		);
		return c.body(null, 204);
	});

	routes.post("/integrations/:id/rotate-secret", async (c) =>
		c.json(
			await rotateGithubSecret(
				ctx,
				requireActor(c.var.actor),
				c.req.param("id"),
			),
		),
	);

	return routes;
}
