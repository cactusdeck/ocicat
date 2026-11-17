import type { RoadmapDTO } from "@cactusdeck/pulso-shared";
import { useQuery } from "@tanstack/react-query";
import { checked, get } from "./queries";

/** The roadmap of a workspace, under one prefix so task, project and milestone events mark it stale. */
export const roadmapKeys = {
	all: (ws: string) => ["workspaces", ws, "roadmap"] as const,
};

/** Epics of every readable project and the open milestones (none for a guest): read-only, one request. */
export function useRoadmap(ws: string | undefined) {
	return useQuery({
		queryKey: roadmapKeys.all(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<RoadmapDTO>(
					`/workspaces/${encodeURIComponent(ws ?? "")}/roadmap`,
					signal,
				),
				(s) => s.RoadmapDTO,
			),
	});
}
