import type { LabelDTO } from "@cactusdeck/pulso-shared";
import { useQuery } from "@tanstack/react-query";
import { checked, get } from "./queries";

/** Label queries live under ["workspaces", ws, "labels"]. Always pass the workspace id. */
export const labelKeys = {
	all: (ws: string) => ["workspaces", ws, "labels"] as const,
};

/** Every label of the workspace (they are few and shared by all its projects). Mutations come with task 12. */
export function useLabels(ws: string | undefined) {
	return useQuery({
		queryKey: labelKeys.all(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<LabelDTO[]>(
					`/workspaces/${encodeURIComponent(ws ?? "")}/labels`,
					signal,
				),
				(s) => s.LabelDTO.array(),
			),
	});
}
