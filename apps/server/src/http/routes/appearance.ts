import {
	addBrandAsset,
	assertCan,
	getInstanceAppearance,
	getInstanceTheme,
	getWorkspaceAppearance,
	getWorkspaceTheme,
	resolveWorkspace,
	updateInstanceAppearance,
	updateWorkspaceAppearance,
} from "@ocicat/core";
import {
	ATTACHMENT_READ_DEADLINE_MS,
	BRAND_ASSET_MAX_BYTES_BY_PURPOSE,
	BRAND_ASSET_PURPOSES,
	type BrandAssetPurpose,
	OcicatError,
	type UpdateInstanceAppearanceInput,
	type UpdateWorkspaceAppearanceInput,
} from "@ocicat/shared";
import { type Context, Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { uploaderOf } from "../uploadGate";

/** What a workspace may upload: its logos and its loading animation, no sign-in image. */
const WORKSPACE_PURPOSES: readonly BrandAssetPurpose[] = ["logo", "loading"];

/**
 * What an upload is for, from `?purpose=` (none = a logo), read before the body
 * so the right cap applies. A workspace has no sign-in image.
 */
function purposeOf(c: Context, workspace: boolean): BrandAssetPurpose {
	const asked = c.req.query("purpose") ?? "logo";
	const valid: readonly string[] = workspace
		? WORKSPACE_PURPOSES
		: BRAND_ASSET_PURPOSES;
	if (!valid.includes(asked))
		throw new OcicatError(
			"validation",
			workspace && asked === "login"
				? {
						es: "La imagen de inicio de sesión es solo de la instalación",
						en: "The sign-in image belongs to the installation only",
					}
				: {
						es: "Ese uso de la imagen no existe",
						en: "That image use does not exist",
					},
			{ field: "purpose", valid: [...valid] },
		);
	return asked as BrandAssetPurpose;
}

/** How the installation and each workspace look; writing it is administering, so never with a token. */
export function appearanceRoutes({
	ctx,
	limits,
	uploads,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const instance = { type: "instance" } as const;

	const workspaceOf = async (param: string) =>
		(await resolveWorkspace(ctx.db, param)).id;

	routes.get("/admin/appearance", async (c) => {
		await assertCan(
			ctx,
			requireActor(c.var.actor),
			"instance.manage",
			instance,
		);
		return c.json({
			appearance: await getInstanceAppearance(ctx),
			theme: await getInstanceTheme(ctx),
		});
	});

	routes.patch("/admin/appearance", async (c) => {
		const actor = requireActor(c.var.actor);
		await updateInstanceAppearance(
			ctx,
			actor,
			await readJson<UpdateInstanceAppearanceInput>(c),
		);
		return c.json({
			appearance: await getInstanceAppearance(ctx),
			theme: await getInstanceTheme(ctx),
		});
	});

	routes.post("/admin/appearance/assets", async (c) => {
		const actor = requireActor(c.var.actor);
		// Permission first: the body of someone who may not upload is never read.
		await assertCan(ctx, actor, "instance.manage", instance);
		const purpose = purposeOf(c, false);
		const data = await uploads.read(
			c,
			{ userId: uploaderOf(actor), workspaceId: null },
			BRAND_ASSET_MAX_BYTES_BY_PURPOSE[purpose],
			ATTACHMENT_READ_DEADLINE_MS,
			() => {
				if (actor.kind === "user") limits.upload.hit(actor.userId);
			},
		);
		if (data instanceof Response) return data;
		return c.json(
			await addBrandAsset(ctx, actor, { workspaceId: null }, data, purpose),
			201,
		);
	});

	routes.get("/workspaces/:ws/theme", async (c) =>
		c.json(
			await getWorkspaceTheme(
				ctx,
				requireActor(c.var.actor),
				await workspaceOf(c.req.param("ws")),
			),
		),
	);

	routes.get("/workspaces/:ws/appearance", async (c) =>
		c.json(
			await getWorkspaceAppearance(
				ctx,
				requireActor(c.var.actor),
				await workspaceOf(c.req.param("ws")),
			),
		),
	);

	routes.patch("/workspaces/:ws/appearance", async (c) => {
		const actor = requireActor(c.var.actor);
		const workspaceId = await workspaceOf(c.req.param("ws"));
		const theme = await updateWorkspaceAppearance(
			ctx,
			actor,
			workspaceId,
			await readJson<UpdateWorkspaceAppearanceInput>(c),
		);
		return c.json({
			appearance: await getWorkspaceAppearance(ctx, actor, workspaceId),
			theme,
		});
	});

	routes.post("/workspaces/:ws/appearance/assets", async (c) => {
		const actor = requireActor(c.var.actor);
		const workspaceId = await workspaceOf(c.req.param("ws"));
		await assertCan(ctx, actor, "workspace.manage", {
			type: "workspace",
			workspaceId,
		});
		const purpose = purposeOf(c, true);
		const data = await uploads.read(
			c,
			{ userId: uploaderOf(actor), workspaceId },
			BRAND_ASSET_MAX_BYTES_BY_PURPOSE[purpose],
			ATTACHMENT_READ_DEADLINE_MS,
			() => {
				if (actor.kind === "user") limits.upload.hit(actor.userId);
			},
		);
		if (data instanceof Response) return data;
		return c.json(
			await addBrandAsset(ctx, actor, { workspaceId }, data, purpose),
			201,
		);
	});

	return routes;
}
