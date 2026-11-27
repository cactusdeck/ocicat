import { isBuiltInLayout } from "@cactusdeck/pulso-shared";
import {
	Component,
	type ErrorInfo,
	type ReactNode,
	useEffect,
	useSyncExternalStore,
} from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router";
import { useInstance } from "../api/queries";
import { ScreenLoading } from "../features/auth/guards";
import { useCurrentProject } from "../features/projects/ProjectContext";
import NotFound from "../features/shell/NotFound";
import { useShell } from "../features/shell/ShellContext";
import { useT } from "../i18n";
import { writeLastLayout } from "../storage/lastLayout";
import {
	type ActiveExtension,
	extensionOfThisPage,
	extensionState,
	subscribeExtension,
} from "./registry";

/**
 * Where the extension's pieces show in Pulso's screens. A slot paints nothing
 * without a loaded module; whatever a module's element throws while painting
 * takes down its own slot only.
 */

/**
 * The loaded module, and whether this page is still waiting for one: its
 * chunk is named by `/instance` and has not finished loading yet.
 */
export function useExtension(): {
	pending: boolean;
	active: ActiveExtension | null;
} {
	const state = useSyncExternalStore(subscribeExtension, extensionState);
	const instance = useInstance().data;
	const page = instance ? extensionOfThisPage(instance.extension) : null;
	return {
		pending: Boolean(page?.web) && !state.settled,
		active: state.active,
	};
}

type TabSlot = "adminTabs" | "settingsTabs" | "projectTabs";

/** The module's tabs of a frame: `<base>/ext/<id>/<path>` and their label of this paint. */
export function useExtensionTabs(
	slot: TabSlot,
	base: string | null,
): Array<{ to: string; label: string }> {
	useT();
	const { active } = useExtension();
	if (!active || base === null) return [];
	return (active.parts[slot] ?? []).map((tab) => ({
		to: `${base}/ext/${active.id}/${tab.path}`,
		label: tab.label(),
	}));
}

/** The project layouts the module brings, as `ext:<id>.<name>`, with their label. */
export function useExtensionLayouts(): Array<{
	layout: string;
	label: string;
}> {
	useT();
	const { active } = useExtension();
	if (!active) return [];
	return (active.parts.layouts ?? []).map((l) => ({
		layout: `ext:${active.id}.${l.name}`,
		label: l.label(),
	}));
}

/** A module's element that throws is left out (with a warning), never the screen around it. */
class SlotBoundary extends Component<
	{ children: ReactNode },
	{ failed: boolean }
> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	componentDidCatch(error: unknown, _info: ErrorInfo) {
		let what = "unreadable";
		try {
			what = error instanceof Error ? String(error.message) : typeof error;
		} catch {
			// a value that throws when read says nothing
		}
		console.warn(`[extension] a piece failed while painting: ${what}`);
	}
	render() {
		return this.state.failed ? null : this.props.children;
	}
}

/**
 * The module's pages under `ext/:extId/*`: its `routes`, or the pages of one
 * kind of its tabs. Another id, an unknown path or no module is not found.
 */
export function ExtensionPage({ slot }: { slot: "routes" | TabSlot }) {
	const { extId } = useParams();
	const { pathname } = useLocation();
	const { pending, active } = useExtension();
	if (!active || active.id !== extId)
		return pending ? <ScreenLoading /> : <NotFound />;
	const pages = active.parts[slot] ?? [];
	return (
		<Routes>
			{pages.map((page) => (
				<Route
					key={page.path}
					path={page.path}
					element={
						// Another address (another workspace or project) is a new try.
						<SlotBoundary key={pathname}>{page.element}</SlotBoundary>
					}
				/>
			))}
			<Route path="*" element={<NotFound />} />
		</Routes>
	);
}

/**
 * `/w/:ws/p/:key/view/:layout`: the module's layout of the project. A layout
 * nobody brings here (no module, or one without it) opens the list, with the
 * address's view and filters.
 */
export function ExtensionLayoutPage() {
	const { layout = "" } = useParams();
	const project = useCurrentProject();
	const { workspace } = useShell();
	const { search } = useLocation();
	const { pending, active } = useExtension();
	const found = active?.parts.layouts?.find(
		(l) => `ext:${active.id}.${l.name}` === layout,
	);
	useEffect(() => {
		if (found && active)
			writeLastLayout(project.id, `ext:${active.id}.${found.name}`);
	}, [found, active, project.id]);
	if (!found) {
		if (pending) return <ScreenLoading />;
		const to = isBuiltInLayout(layout) ? layout : "list";
		return (
			<Navigate
				to={{
					pathname: `/w/${workspace?.slug ?? ""}/p/${project.key}/${to}`,
					search,
				}}
				replace
			/>
		);
	}
	const Layout = found.element;
	return (
		<SlotBoundary key={project.key}>
			<Layout projectKey={project.key} />
		</SlotBoundary>
	);
}

/** The module's sections of a task, in its order. */
export function ExtensionTaskSections({
	taskId,
	projectId,
}: {
	taskId: string;
	projectId: string;
}) {
	const { active } = useExtension();
	const sections = active?.parts.taskSections ?? [];
	return sections.map(({ id, element: Section }) => (
		<SlotBoundary key={`${taskId}:${id}`}>
			<Section taskId={taskId} projectId={projectId} />
		</SlotBoundary>
	));
}
