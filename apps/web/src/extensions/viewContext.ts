import {
	type ComponentType,
	createContext,
	createElement,
	lazy,
	Suspense,
	useContext,
	useEffect,
	useRef,
} from "react";
import { followProjectTasks } from "../realtime/invalidate";
import type { FilterBarProps, ProjectView, WebHost } from "./registry";

/**
 * `WebHost.views`, light on purpose: the loader holds it, so it is fetched wherever an extension
 * brings a chunk. The frame that gives it its values (the project's filter, lookups, side panel and
 * filter bar) is `hostViews.tsx`, fetched the first time one of the extension's layouts opens.
 */

/** What the frame of a module's layout gives the pieces of `WebHost.views`. */
export interface ViewFrame {
	view: ProjectView;
	openTask(ref: string, from?: HTMLElement): void;
	FilterBar: ComponentType<FilterBarProps>;
}

export const ViewFrameContext = createContext<ViewFrame | null>(null);

const OUTSIDE = "Solo dentro de una vista de proyecto de la extensión";

function useFrame(): ViewFrame {
	const frame = useContext(ViewFrameContext);
	if (!frame) throw new Error(OUTSIDE);
	return frame;
}

type LayoutElement = ComponentType<{ projectKey: string }>;

const Frame = lazy(() => import("./hostViews"));

/** `Layout` inside Pulso's frame of a project's view (see `hostViews.tsx`). */
export function inViewFrame(Layout: LayoutElement): LayoutElement {
	return function Framed({ projectKey }) {
		return createElement(
			Suspense,
			{ fallback: null },
			createElement(Frame, { Layout, projectKey }),
		);
	};
}

export const views: WebHost["views"] = {
	FilterBar(props) {
		return createElement(useFrame().FilterBar, props);
	},
	useProjectView: () => useFrame().view,
	useOpenTask: () => useFrame().openTask,
	useTaskChanges(onChange) {
		const { workspace, project } = useFrame().view;
		const latest = useRef(onChange);
		latest.current = onChange;
		const workspaceId = workspace.id;
		const projectId = project.id;
		useEffect(
			() =>
				followProjectTasks({
					workspaceId,
					projectId,
					onChange: (ids) => latest.current(ids),
				}),
			[workspaceId, projectId],
		);
	},
};
