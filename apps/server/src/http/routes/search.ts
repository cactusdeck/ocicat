import { countTasks, searchTasks } from "@cactusdeck/pulso-core";
import type {
	CountTasksInput,
	SearchTasksInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { withWorkspace } from "./withWorkspace";

type Body<T> = Omit<T, "workspaceId">;

/** Read-only queries; they are POST because the filter does not fit a query string. */
export function searchRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.post("/workspaces/:ws/tasks/search", async (c) => {
		const actor = requireActor(c.var.actor);
		const body = await readJson<Body<SearchTasksInput>>(c);
		return c.json(
			await searchTasks(
				ctx,
				actor,
				withWorkspace<SearchTasksInput>(c.req.param("ws"), body),
			),
		);
	});

	routes.post("/workspaces/:ws/tasks/counts", async (c) => {
		const actor = requireActor(c.var.actor);
		const body = await readJson<Body<CountTasksInput>>(c);
		return c.json(
			await countTasks(
				ctx,
				actor,
				withWorkspace<CountTasksInput>(c.req.param("ws"), body),
			),
		);
	});

	return routes;
}
