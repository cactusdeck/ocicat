import {
	type Actor,
	type Ctx,
	getTaskById,
	listLabels,
	listProjectPeople,
	listStatuses,
} from "@cactusdeck/pulso-core";
import { type McpLocale, type Names, NO_NAMES } from "./format";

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
	locale: McpLocale,
	opts: {
		people?: boolean;
		labels?: boolean;
		/** Ids of epics to name by reference (`KEY-N`). */
		epicIds?: string[];
	} = {},
): Promise<Names> {
	const names = NO_NAMES(locale);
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
	for (const id of new Set(opts.epicIds ?? [])) {
		try {
			names.epic.set(id, (await getTaskById(ctx, actor, id)).ref);
		} catch {
			// An epic the caller cannot read has no name: the line is left out.
		}
	}
	return names;
}
