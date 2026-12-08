import {
	createProject,
	getProject,
	getProjectAccess,
	listProjectPeople,
	listProjects,
	setProjectAccess,
	setProjectArchived,
	updateProject,
} from "@cactusdeck/pulso-core";
import {
	type CreateProjectInput,
	PulsoError,
	type SetProjectAccessInput,
	type UpdateProjectInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

const ARCHIVED_VALUES = ["1", "true", "0", "false"];

export function projectRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/projects", async (c) => {
		const actor = requireActor(c.var.actor);
		const raw = c.req.query("archived");
		if (raw !== undefined && !ARCHIVED_VALUES.includes(raw))
			throw new PulsoError(
				"validation",
				{
					es: "Valor no válido en «archived»: usa 1, true, 0 o false",
					en: "Invalid value in “archived”: use 1, true, 0 or false",
				},
				{ field: "archived", valid: ARCHIVED_VALUES },
			);
		return c.json(
			await listProjects(ctx, actor, c.req.param("ws"), {
				archived: raw === "1" || raw === "true",
			}),
		);
	});

	routes.post("/workspaces/:ws/projects", async (c) => {
		const actor = requireActor(c.var.actor);
		const project = await createProject(
			ctx,
			actor,
			c.req.param("ws"),
			await readJson<CreateProjectInput>(c),
		);
		return c.json(project, 201);
	});

	routes.get("/workspaces/:ws/projects/:ref", async (c) =>
		c.json(
			await getProject(
				ctx,
				requireActor(c.var.actor),
				c.req.param("ws"),
				c.req.param("ref"),
			),
		),
	);

	routes.patch("/projects/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateProject(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateProjectInput>(c),
			),
		);
	});

	routes.post("/projects/:id/archive", async (c) =>
		c.json(
			await setProjectArchived(
				ctx,
				requireActor(c.var.actor),
				c.req.param("id"),
				true,
			),
		),
	);

	routes.post("/projects/:id/unarchive", async (c) =>
		c.json(
			await setProjectArchived(
				ctx,
				requireActor(c.var.actor),
				c.req.param("id"),
				false,
			),
		),
	);

	routes.get("/projects/:id/access", async (c) =>
		c.json(
			await getProjectAccess(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.put("/projects/:id/access", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await setProjectAccess(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<SetProjectAccessInput>(c),
			),
		);
	});

	routes.get("/projects/:id/people", async (c) =>
		c.json(
			await listProjectPeople(
				ctx,
				requireActor(c.var.actor),
				c.req.param("id"),
			),
		),
	);

	return routes;
}
