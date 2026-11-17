import {
	ROADMAP_EPICS_PER_PROJECT,
	type RoadmapDTO,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import { progressOfTasks } from "./cycleHandlers";
import type { FakeDb } from "./handlers";
import { milestonesOfWorkspace } from "./milestoneHandlers";
import type { TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";

/** The fake of `GET /workspaces/:ws/roadmap`, copied from core's `roadmap.ts`: readable, unarchived projects with epics, open milestones (none for a guest). */
export function roadmapHandlers(db: FakeDb, h: TaskHandlerHelpers) {
	return [
		http.get(`${BASE}/workspaces/:ws/roadmap`, ({ params }) => {
			if (!h.me()) return h.unauth();
			const w = h.ws(params.ws);
			if (!w || !h.roleIn(w.id))
				return h.err(404, "not_found", "No encontramos ese espacio de trabajo");
			const bad = h.failure("GET", `/workspaces/${w.id}/roadmap`);
			if (bad) return bad;
			db.reads.push(`/workspaces/${w.id}/roadmap`);
			const projects: RoadmapDTO["projects"] = [];
			for (const project of [...db.projects]
				.filter(
					(p) =>
						p.workspaceId === w.id && p.archivedAt === null && h.canRead(p),
				)
				.sort((a, b) => (a.name < b.name ? -1 : 1))) {
				const epics = db.tasks
					.filter((t) => t.projectId === project.id && t.type === "epic")
					.sort((a, b) => {
						const [sa, sb] = [a.startDate ?? "￿", b.startDate ?? "￿"];
						return sa === sb ? a.number - b.number : sa < sb ? -1 : 1;
					})
					.slice(0, ROADMAP_EPICS_PER_PROJECT);
				if (epics.length === 0) continue;
				projects.push({
					project: {
						id: project.id,
						key: project.key,
						name: project.name,
						color: project.color,
						icon: project.icon,
					},
					epics: epics.map((e) => ({
						ref: e.ref,
						title: e.title,
						startDate: e.startDate,
						dueDate: e.dueDate,
						progress: progressOfTasks(
							db,
							db.tasks.filter((t) => t.epicId === e.id),
						),
					})),
				});
			}
			const milestones =
				h.roleIn(w.id) === "guest"
					? []
					: milestonesOfWorkspace(db, w.id)
							.filter((m) => m.closedAt === null)
							.map((m) => ({
								id: m.id,
								workspaceId: m.workspaceId,
								name: m.name,
								description: m.description,
								targetDate: m.targetDate,
								closedAt: m.closedAt,
								progress: progressOfTasks(
									db,
									db.tasks.filter(
										(t) =>
											t.milestoneId === m.id &&
											db.projects.some(
												(p) => p.id === t.projectId && h.canRead(p),
											),
									),
								),
							}));
			return HttpResponse.json({ projects, milestones } satisfies RoadmapDTO);
		}),
	];
}
