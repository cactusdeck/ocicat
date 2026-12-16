import { type Actor, appNameOf, assertCan } from "@ocicat/core";
import {
	ATTACHMENT_READ_DEADLINE_MS,
	LicenseKeyInput,
	OcicatError,
} from "@ocicat/shared";
import { type Context, Hono } from "hono";
import { HostClosingError } from "../../extensions/host";
import type { LicenseManager } from "../../license/manager";
import { MODULE_MAX_BYTES } from "../../license/moduleFile";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { closingResponse } from "../closing";
import { languageOf } from "../errors";
import { type AppEnv, requireActor } from "../session";
import { uploaderOf } from "../uploadGate";

const instance = { type: "instance" } as const;

/**
 * Administration → License: the installation's license key and signed
 * module. Installation admins only, never with a token (`bearer.ts` keeps
 * these out of its allow-list). No answer carries the key: its buyer,
 * edition, end of updates and last 6 characters at most. A refused key or
 * file is 422 with `details.problem`; a module body is cut at 10 MB (413).
 */
export function licenseRoutes({
	ctx,
	license,
	limits,
	uploads,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	// `boot.ts` and `makeTestApp` always pass one; an app built without it has no license page.
	if (!license) return routes;

	/** The admin acting, checked before anything of the request is read. */
	const admin = async (c: Context<AppEnv>): Promise<Actor> => {
		const actor = requireActor(c.var.actor);
		await assertCan(ctx, actor, "instance.manage", instance);
		return actor;
	};
	/** A change that activates a module answers 503 once Ocicat is closing. */
	const changing = async (
		c: Context<AppEnv>,
		work: (m: LicenseManager) => Promise<unknown>,
	): Promise<Response> => {
		try {
			return c.json(await work(license));
		} catch (e) {
			if (e instanceof HostClosingError)
				return closingResponse(c, appNameOf(ctx));
			throw e;
		}
	};

	routes.get("/admin/license", async (c) => {
		await admin(c);
		return c.json(await license.status(languageOf(c)));
	});

	routes.put("/admin/license/key", async (c) => {
		const actor = await admin(c);
		// A body that is not JSON is one more malformed key (C24).
		const body = await readJson(c).catch((e: unknown) => {
			if (e instanceof OcicatError && e.code === "validation") return undefined;
			throw e;
		});
		const input = LicenseKeyInput.safeParse(body);
		if (!input.success)
			throw new OcicatError(
				"validation",
				{
					es: "Pega la clave de licencia completa.",
					en: "Paste the whole license key.",
				},
				{
					field: "key",
					problem: "malformed",
				},
			);
		return changing(c, (m) => m.setKey(actor, input.data.key, languageOf(c)));
	});

	routes.delete("/admin/license/key", async (c) => {
		const actor = await admin(c);
		return changing(c, (m) => m.removeKey(actor, languageOf(c)));
	});

	routes.post("/admin/license/module", async (c) => {
		const actor = await admin(c);
		// Read whole before the manager's lock, cut as soon as it passes 10 MB.
		const bytes = await uploads.read(
			c,
			{ userId: uploaderOf(actor), workspaceId: null },
			MODULE_MAX_BYTES,
			ATTACHMENT_READ_DEADLINE_MS,
			() => {
				if (actor.kind === "user") limits.upload.hit(actor.userId);
			},
		);
		if (bytes instanceof Response) return bytes;
		return changing(c, (m) => m.installModule(actor, bytes, languageOf(c)));
	});

	routes.delete("/admin/license/module", async (c) => {
		const actor = await admin(c);
		return changing(c, (m) => m.removeModule(actor, languageOf(c)));
	});

	return routes;
}
