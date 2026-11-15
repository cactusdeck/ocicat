import {
	type Actor,
	type Ctx,
	listLabels,
	listProjectPeople,
	listStatuses,
} from "@cactusdeck/pulso-core";
import type { Names } from "./format";

/**
 * The names behind the ids of tasks of these projects, read through the
 * services with the caller's own rights (so nothing the token cannot read
 * is named). People are looked up only when the output shows some.
 */
export async function loadNames(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	projectIds: string[],
	opts: { people?: boolean; labels?: boolean } = {},
): Promise<Names> {
	const names: Names = {
		status: new Map(),
		person: new Map(),
		label: new Map(),
	};
	for (const projectId of new Set(projectIds)) {
		for (const s of await listStatuses(ctx, actor, projectId))
			names.status.set(s.id, { name: s.name, category: s.category });
		if (opts.people !== false)
			for (const p of await listProjectPeople(ctx, actor, projectId))
				names.person.set(p.id, p.name);
	}
	if (opts.labels !== false)
		for (const l of await listLabels(ctx, actor, workspaceId))
			names.label.set(l.id, l.name);
	return names;
}
