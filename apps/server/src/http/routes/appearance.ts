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
} from "@cactusdeck/pulso-core";
import {
	ATTACHMENT_READ_DEADLINE_MS,
	BRAND_ASSET_MAX_BYTES,
	type UpdateInstanceAppearanceInput,
	type UpdateWorkspaceAppearanceInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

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
		const data = await uploads.read(
			c,
			BRAND_ASSET_MAX_BYTES,
			ATTACHMENT_READ_DEADLINE_MS,
			() => {
				if (actor.kind === "user") limits.upload.hit(actor.userId);
			},
		);
		if (data instanceof Response) return data;
		return c.json(
			await addBrandAsset(ctx, actor, { workspaceId: null }, data),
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
		const data = await uploads.read(
			c,
			BRAND_ASSET_MAX_BYTES,
			ATTACHMENT_READ_DEADLINE_MS,
			() => {
				if (actor.kind === "user") limits.upload.hit(actor.userId);
			},
		);
		if (data instanceof Response) return data;
		return c.json(await addBrandAsset(ctx, actor, { workspaceId }, data), 201);
	});

	return routes;
}
