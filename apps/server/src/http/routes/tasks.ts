import {
	addRelation,
	createTask,
	deleteTask,
	getTask,
	getTaskById,
	listActivity,
	listDependencies,
	listTasks,
	moveTask,
	removeRelation,
	restoreTask,
	updateTask,
} from "@cactusdeck/pulso-core";
import {
	ActivityQuery,
	type CreateRelationInput,
	type CreateTaskInput,
	ListTasksQuery,
	type MoveTaskInput,
	type UpdateTaskInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { parseWith } from "../validate";

export function taskRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/projects/:id/tasks", async (c) => {
		const actor = requireActor(c.var.actor);
		const query = parseWith(ListTasksQuery, {
			...c.req.query(),
			projectId: c.req.param("id"),
		});
		return c.json(await listTasks(ctx, actor, query));
	});

	routes.get("/projects/:id/dependencies", async (c) =>
		c.json(
			await listDependencies(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.post("/tasks", async (c) => {
		const actor = requireActor(c.var.actor);
		const task = await createTask(
			ctx,
			actor,
			await readJson<CreateTaskInput>(c),
		);
		return c.json(task, 201);
	});

	routes.get("/tasks/:id", async (c) =>
		c.json(
			await getTaskById(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.get("/workspaces/:ws/tasks/:ref", async (c) =>
		c.json(
			await getTask(
				ctx,
				requireActor(c.var.actor),
				c.req.param("ws"),
				c.req.param("ref"),
			),
		),
	);

	routes.patch("/tasks/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateTask(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateTaskInput>(c),
			),
		);
	});

	routes.post("/tasks/:id/move", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await moveTask(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<MoveTaskInput>(c),
			),
		);
	});

	routes.delete("/tasks/:id", async (c) => {
		await deleteTask(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	routes.post("/tasks/:id/restore", async (c) =>
		c.json(
			await restoreTask(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.post("/tasks/:id/relations", async (c) => {
		const actor = requireActor(c.var.actor);
		const relation = await addRelation(
			ctx,
			actor,
			c.req.param("id"),
			await readJson<CreateRelationInput>(c),
		);
		return c.json(relation, 201);
	});

	routes.delete("/relations/:id", async (c) => {
		await removeRelation(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	routes.get("/tasks/:id/activity", async (c) => {
		const actor = requireActor(c.var.actor);
		const query = parseWith(ActivityQuery, c.req.query());
		return c.json(await listActivity(ctx, actor, c.req.param("id"), query));
	});

	return routes;
}
