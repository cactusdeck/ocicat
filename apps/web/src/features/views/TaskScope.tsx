import type {
	LabelDTO,
	PersonDTO,
	ProjectDetailDTO,
	ProjectDTO,
	StatusDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { useMemo } from "react";
import { useLabels } from "../../api/labels";
import { useProjectPeople } from "../../api/projects";
import type { TaskLookups } from "../tasks/TaskRow";
import type { SentenceLookups } from "./filterSentence";

/** What a view needs to know about where it is: the workspace, the project (if any) and the names of ids. */
export interface Scope {
	workspace: WorkspaceDTO;
	/** Set on a project's page; absent on a view of the whole workspace. */
	project?: ProjectDetailDTO;
	/** The statuses of the project in order (of every readable project on a workspace page). */
	statuses: StatusDTO[];
	people: PersonDTO[];
	labels: LabelDTO[];
	/** The projects a task in this scope can belong to (just the project on a project page). */
	projects: ProjectDTO[];
}

const byName = <T extends { id: string; name: string }>(items: readonly T[]) =>
	new Map(items.map((item) => [item.id, item]));

/** The id-to-name maps of a scope, for the sentence and the pickers. */
export function scopeLookups(
	scope: Pick<Scope, "statuses" | "people" | "labels" | "projects">,
): SentenceLookups {
	return {
		statuses: byName(scope.statuses),
		people: byName(scope.people),
		labels: byName(scope.labels),
		projects: byName(scope.projects),
	};
}

/** The same maps shaped for `TaskRow`. */
export function rowLookups(scope: Scope): TaskLookups {
	return {
		slug: scope.workspace.slug,
		people: new Map(scope.people.map((p) => [p.id, p])),
		labels: new Map(scope.labels.map((l) => [l.id, l])),
	};
}

/**
 * The scope of a project page. `ready` is false until the people and the labels have loaded: a
 * sentence built before that would call every name "(eliminado)".
 */
export function useProjectScope(
	workspace: WorkspaceDTO,
	project: ProjectDetailDTO,
): { scope: Scope; ready: boolean } {
	const people = useProjectPeople(project.id);
	const labels = useLabels(workspace.id);
	const scope = useMemo<Scope>(
		() => ({
			workspace,
			project,
			statuses: [...project.statuses].sort((a, b) =>
				a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
			),
			people: people.data ?? [],
			labels: labels.data ?? [],
			projects: [project],
		}),
		[workspace, project, people.data, labels.data],
	);
	return {
		scope,
		ready: people.data !== undefined && labels.data !== undefined,
	};
}
