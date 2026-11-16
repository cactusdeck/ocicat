import {
	GROUP_FIELDS,
	type GroupField,
	SORT_FIELDS,
} from "@cactusdeck/pulso-shared";
import { useT } from "../../i18n";
import { Button, Menu, type MenuItem } from "../../ui";
import { ChevronDownIcon } from "../../ui/icons";
import { useShell } from "../shell/ShellContext";
import type { Scope } from "./TaskScope";
import type { ViewState } from "./viewState";

/**
 * The "Vista" menu: what to group the tasks by, what to sort them by and in which direction. Each
 * choice goes to the address (see `useViewState`). Grouping by project only makes sense where
 * several projects mix, so a project's own page leaves it out; statuses belong to each project, so a
 * view of the workspace leaves "status" out.
 */
export function ViewOptions({
	scope,
	view,
	grouping = true,
}: {
	scope: Pick<Scope, "project">;
	view: Pick<ViewState, "config" | "setGroupBy" | "setSort">;
	/** False where the layout has its own columns (the board): no "Agrupar por". */
	grouping?: boolean;
}) {
	const t = useT();
	const { isGuest } = useShell();
	const { groupBy, sort } = view.config;
	// A project's own page has no project groups; a view of the workspace has no status groups.
	// Cycles belong to a project that has them on; a guest does not see milestones.
	const groups = GROUP_FIELDS.filter((field: GroupField) =>
		field === "milestone"
			? !isGuest
			: field === "cycle"
				? scope.project?.cyclesEnabled === true
				: scope.project
					? field !== "project"
					: field !== "status",
	);
	const items: MenuItem[] = [
		...(grouping
			? [
					{ heading: t("view.group") },
					...groups.map((field) => ({
						id: `group-${field}`,
						label: t(`view.group.${field}`),
						checked: groupBy === field,
						onSelect: () => view.setGroupBy(field),
					})),
					{ separator: true as const },
				]
			: []),
		{ heading: t("view.sort") },
		...SORT_FIELDS.map((field) => ({
			id: `sort-${field}`,
			label: t(`view.sort.${field}`),
			checked: sort.field === field,
			onSelect: () => view.setSort({ field, dir: sort.dir }),
		})),
		{ separator: true },
		{ heading: t("view.direction") },
		...(["asc", "desc"] as const).map((dir) => ({
			id: `dir-${dir}`,
			label: t(`view.dir.${dir}`),
			checked: sort.dir === dir,
			disabled: sort.field === "rank",
			onSelect: () => view.setSort({ field: sort.field, dir }),
		})),
	];
	return (
		<Menu
			align="end"
			trigger={
				<Button size="sm" variant="ghost">
					{t("view.options")}
					<ChevronDownIcon size={14} />
				</Button>
			}
			items={items}
		/>
	);
}
