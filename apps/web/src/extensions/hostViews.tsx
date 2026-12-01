import type { ProjectDetailDTO, WorkspaceDTO } from "@cactusdeck/pulso-shared";
import { useQueryClient } from "@tanstack/react-query";
import {
	type ComponentType,
	createContext,
	useCallback,
	useContext,
	useMemo,
} from "react";
import { projectKeys } from "../api/projects";
import { Skeleton } from "../features/common/Skeleton";
import { useCurrentProject } from "../features/projects/ProjectContext";
import { rightsOf } from "../features/projects/useProjectRights";
import { useShell } from "../features/shell/ShellContext";
import { PeekProvider, usePeekOpener } from "../features/tasks/PeekProvider";
import { PROJECT_DEFAULTS } from "../features/views/defaults";
import { FilterBar } from "../features/views/FilterBar";
import { type Scope, useProjectScope } from "../features/views/TaskScope";
import {
	layoutSegment,
	useViewState,
	type ViewState,
} from "../features/views/viewState";
import type { FilterBarProps, ProjectLookups, ProjectView } from "./registry";
import { type ViewFrame, ViewFrameContext } from "./viewContext";

/**
 * The frame of an extension's project layout: the project's view (filter in the address, as the
 * list reads it), its lookups, Pulso's side panel and its filter bar. A chunk of its own, fetched
 * the first time one of the extension's layouts opens (`check:bundle` fails if this marker reaches
 * the initial JavaScript or the loader's chunk).
 */
export const VIEWS_MARKER = "pulso-extension-views";

type LayoutElement = ComponentType<{ projectKey: string }>;

/** What the filter bar of the frame needs and the extension never sees. */
const BarContext = createContext<{
	scope: Scope;
	view: ViewState;
	ready: boolean;
} | null>(null);

export default function ExtensionViewFrame({
	Layout,
	projectKey,
}: {
	Layout: LayoutElement;
	projectKey: string;
}) {
	const project = useCurrentProject();
	const { workspace } = useShell();
	if (!workspace) return null;
	return (
		<PeekProvider>
			<Frame
				workspace={workspace}
				project={project}
				Layout={Layout}
				projectKey={projectKey}
			/>
		</PeekProvider>
	);
}
ExtensionViewFrame.displayName = VIEWS_MARKER;

function Frame({
	workspace,
	project,
	Layout,
	projectKey,
}: {
	workspace: WorkspaceDTO;
	project: ProjectDetailDTO;
	Layout: LayoutElement;
	projectKey: string;
}) {
	const { isGuest } = useShell();
	const qc = useQueryClient();
	const peek = usePeekOpener();
	const view = useViewState(PROJECT_DEFAULTS.list, {
		layoutPath: (layout) =>
			`/w/${workspace.slug}/p/${project.key}/${layoutSegment(layout)}`,
	});
	const { scope, ready, settled } = useProjectScope(workspace, project);
	const rights = useMemo(() => rightsOf(project, isGuest), [project, isGuest]);
	const lookups = useMemo<ProjectLookups | null>(
		() =>
			settled
				? {
						statuses: scope.statuses,
						people: scope.people,
						labels: scope.labels,
						cycles: scope.cycles ?? [],
						milestones: isGuest ? [] : (scope.milestones ?? []),
						fields: scope.fields ?? [],
						epics: (scope.epics ?? []).map(({ id, ref, title }) => ({
							id,
							ref,
							title,
						})),
					}
				: null,
		[settled, scope, isGuest],
	);
	const refreshRights = useCallback(
		() =>
			qc.invalidateQueries({
				queryKey: projectKeys.detail(workspace.id, project.key),
			}),
		[qc, workspace.id, project.key],
	);
	const openTask = useCallback(
		(ref: string, from?: HTMLElement) => {
			// Without an element, the focus goes back to what had it when the panel opened.
			const active = document.activeElement;
			peek?.(
				ref,
				from ?? (active instanceof HTMLElement ? active : document.body),
			);
		},
		[peek],
	);
	const filter = view.config.filter;
	const projectView = useMemo<ProjectView>(
		() => ({
			workspace,
			project,
			filter,
			rights,
			isGuest,
			archived: project.archivedAt !== null,
			refreshRights,
			lookups,
		}),
		[workspace, project, filter, rights, isGuest, refreshRights, lookups],
	);
	// The bar reads the filter and changes it: a new value only when one of those changes.
	// biome-ignore lint/correctness/useExhaustiveDependencies: `view` is a new object each render; what the bar uses of it is listed.
	const bar = useMemo(
		() => ({ scope, view, ready }),
		[scope, ready, view.config, view.setFilter, view.clear],
	);
	const frame = useMemo<ViewFrame>(
		() => ({ view: projectView, openTask, FilterBar: HostFilterBar }),
		[projectView, openTask],
	);
	return (
		<BarContext.Provider value={bar}>
			<ViewFrameContext.Provider value={frame}>
				<Layout projectKey={projectKey} />
			</ViewFrameContext.Provider>
		</BarContext.Provider>
	);
}

/** Pulso's filter bar of the frame's project, with what the extension says of its counts. */
function HostFilterBar({
	counts,
	countsFailed = false,
	onRetryCounts,
	ignoredConditions,
}: FilterBarProps) {
	const bar = useContext(BarContext);
	// One string, so a new list with the same conditions is the same scope.
	const ignored = ignoredConditions?.join("\n") ?? "";
	const scope = useMemo(
		() =>
			bar && ignored !== ""
				? { ...bar.scope, ignoredConditions: new Set(ignored.split("\n")) }
				: bar?.scope,
		[bar, ignored],
	);
	if (!bar || !scope) return null;
	if (!bar.ready)
		return (
			<div aria-hidden="true">
				<Skeleton width="50%" height={20} />
			</div>
		);
	return (
		<FilterBar
			scope={scope}
			view={bar.view}
			counts={counts}
			countsFailed={countsFailed}
			{...(onRetryCounts ? { onRetryCounts } : {})}
		/>
	);
}
