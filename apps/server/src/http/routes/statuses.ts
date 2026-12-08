import {
	createStatus,
	deleteStatus,
	listStatuses,
	moveStatus,
	updateStatus,
} from "@cactusdeck/pulso-core";
import {
	type CreateStatusInput,
	type MoveStatusInput,
	PulsoError,
	type UpdateStatusInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

export function statusRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/projects/:id/statuses", async (c) =>
		c.json(
			await listStatuses(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.post("/projects/:id/statuses", async (c) => {
		const actor = requireActor(c.var.actor);
		const status = await createStatus(
			ctx,
			actor,
			c.req.param("id"),
			await readJson<CreateStatusInput>(c),
		);
		return c.json(status, 201);
	});

	routes.patch("/statuses/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateStatus(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateStatusInput>(c),
			),
		);
	});

	routes.post("/statuses/:id/move", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await moveStatus(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<MoveStatusInput>(c),
			),
		);
	});

	routes.delete("/statuses/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		const replacement = c.req.query("replacement");
		if (!replacement)
			throw new PulsoError(
				"validation",
				{
					es: "Indica el estado de reemplazo en «replacement»",
					en: "Give the replacement status in «replacement»",
				},
				{ field: "replacement" },
			);
		await deleteStatus(ctx, actor, c.req.param("id"), {
			replacementStatusId: replacement,
		});
		return c.body(null, 204);
	});

	return routes;
}
