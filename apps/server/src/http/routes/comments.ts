import {
	createComment,
	deleteComment,
	setReaction,
	updateComment,
} from "@cactusdeck/pulso-core";
import {
	type CreateCommentInput,
	REACTIONS,
	ReactionEmoji,
	type UpdateCommentInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { parseWith } from "../validate";

export function commentRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.post("/tasks/:id/comments", async (c) => {
		const actor = requireActor(c.var.actor);
		const comment = await createComment(
			ctx,
			actor,
			c.req.param("id"),
			await readJson<CreateCommentInput>(c),
		);
		return c.json(comment, 201);
	});

	routes.patch("/comments/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateComment(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateCommentInput>(c),
			),
		);
	});

	routes.delete("/comments/:id", async (c) => {
		await deleteComment(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	for (const [method, on] of [
		["put", true],
		["delete", false],
	] as const) {
		routes[method]("/comments/:id/reactions/:reaction", async (c) => {
			const actor = requireActor(c.var.actor);
			const reaction = parseWith(ReactionEmoji, c.req.param("reaction"), {
				field: "reaction",
				valid: REACTIONS,
			});
			return c.json(
				await setReaction(ctx, actor, c.req.param("id"), reaction, on),
			);
		});
	}

	return routes;
}
