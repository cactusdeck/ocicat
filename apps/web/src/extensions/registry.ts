import type {
	CustomFieldDTO,
	CycleDTO,
	InstanceDTO,
	LabelDTO,
	MilestoneDTO,
	PersonDTO,
	ProjectDetailDTO,
	StatusDTO,
	TaskFilter,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import type { QueryClient } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { useEffect, useRef } from "react";
import { useInstance } from "../api/queries";
import type { ViewerRights } from "../features/projects/useProjectRights";
import { setExtensionMessages, setExtensionWordsLoader, t } from "../i18n";
import { useToast } from "../ui/Toast";

/**
 * The seams of the web for an extension's chunk. This file is in the initial
 * JavaScript, so it holds the types, an empty registry and the few lines that
 * decide whether to fetch the loader at all; the loader and the slots load on
 * demand. Without an extension, nothing else of them is ever asked for.
 */

/**
 * The parts of React Router a module gets: the whole library would grow
 * everyone's initial JavaScript (a namespace cannot be tree-shaken), so only
 * these, which Pulso's own screens already ship.
 */
export type HostRouter = Pick<
	typeof import("react-router"),
	| "createSearchParams"
	| "generatePath"
	| "Link"
	| "matchPath"
	| "Navigate"
	| "NavLink"
	| "Outlet"
	| "Route"
	| "Routes"
	| "useLocation"
	| "useMatch"
	| "useNavigate"
	| "useOutletContext"
	| "useParams"
	| "useSearchParams"
>;

/** The parts of TanStack Query a module gets (same reason as `HostRouter`). */
export type HostQuery = Pick<
	typeof import("@tanstack/react-query"),
	| "keepPreviousData"
	| "skipToken"
	| "useInfiniteQuery"
	| "useIsFetching"
	| "useMutation"
	| "useQueries"
	| "useQuery"
	| "useQueryClient"
>;

/** What the chunk's `register` receives: the host's own copies, so it never brings its own. */
export interface WebHost {
	apiVersion: 1;
	lib: {
		React: typeof import("react");
		/** The chunk is built with `react/jsx-runtime` as an external, taken from here. */
		jsxRuntime: typeof import("react/jsx-runtime");
		router: HostRouter;
		query: HostQuery;
		/** React DOM's portals and synchronous flush, the host's own copy. */
		reactDom: Pick<typeof import("react-dom"), "createPortal" | "flushSync">;
	};
	/** Pulso's component kit. */
	ui: typeof import("../ui");
	/** Pulso's API client, `/api/v1` relative (the module's routes are `/ext/<id>/…`). */
	api: {
		get<T>(path: string): Promise<T>;
		send<T>(method: string, path: string, body?: unknown): Promise<T>;
	};
	/** The module's own words (`ext.<id>.…`), in the active language, else the other one. */
	t(key: string, vars?: Record<string, string | number>): string;
	/** `t`, from inside a component: it paints again when the language changes. */
	useT(): WebHost["t"];
	useInstance: typeof useInstance;
	/**
	 * Pulso's pieces of a project's page, for the module's `layouts` only: used anywhere else (a
	 * route, a tab, a task section) they throw, and that piece is left out.
	 */
	views: {
		/**
		 * Pulso's filter bar of the project: the filter lives in the address, as on the board.
		 * `counts` as the module got them; `ignoredConditions`, those its search left out.
		 */
		FilterBar: ComponentType<FilterBarProps>;
		/** The project of the layout, its filter, what this person may do there and its lookups. */
		useProjectView(): ProjectView;
		/**
		 * Opens a task in Pulso's side panel; when it closes, the focus goes back to `from` (by
		 * default, what had the focus when it opened).
		 */
		useOpenTask(): (ref: string, from?: HTMLElement) => void;
		/**
		 * Calls `onChange` after Pulso's own live refresh for tasks of the project: their ids, or
		 * "project" when many may have changed (a change of many, of the workspace's labels,
		 * milestones or members, the live channel reconnecting, or its first connection when
		 * the view was there before it). Never for comments or other projects.
		 */
		useTaskChanges(
			onChange: (ids: readonly string[] | "project") => void,
		): void;
	};
}

export interface FilterBarProps {
	counts?: { total: number; scopeTotal: number };
	countsFailed?: boolean;
	onRetryCounts?: () => void;
	/** `cf:` conditions the module's search left out (their field is gone): the bar says so. */
	ignoredConditions?: readonly string[];
}

/** What a module's layout sees of its project (see `WebHost.views.useProjectView`). */
export interface ProjectView {
	workspace: WorkspaceDTO;
	project: ProjectDetailDTO;
	/** The filter the address describes, read with the list's defaults (a guest's has no milestones). */
	filter: TaskFilter;
	/** What the server says this person may do in the project (the archive is apart). */
	rights: ViewerRights;
	isGuest: boolean;
	archived: boolean;
	/** Asks the server again what this person may do (the project's details). */
	refreshRights(): Promise<void>;
	/** The project's lookups once they are loaded (null before). */
	lookups: ProjectLookups | null;
}

export interface ProjectLookups {
	/** In the project's order. */
	statuses: StatusDTO[];
	people: PersonDTO[];
	labels: LabelDTO[];
	/** Closed ones too; none where cycles are off. */
	cycles: readonly CycleDTO[];
	/** Closed ones too; none for a guest. */
	milestones: readonly MilestoneDTO[];
	fields: readonly CustomFieldDTO[];
	epics: readonly { id: string; ref: string; title: string }[];
}

/** An extension's words of one language: `ext.<id>.…` keys only. */
export type Words = Record<string, string>;

/** A tab of Administration, Settings or a project, with its page at `<path>`. */
export interface WebTab {
	/** Plain segments, such as `audit` or `rules/new`. */
	path: string;
	/** Asked on each paint, so it follows the language. */
	label: () => string;
	element: ReactNode;
}

export interface WebParts {
	/** Pages of their own: `/w/:ws/ext/<id>/<path>`, inside the shell. */
	routes?: Array<{ path: string; element: ReactNode }>;
	/** `/admin/ext/<id>/<path>` (installation admins only, as the rest of Administration). */
	adminTabs?: WebTab[];
	/** `/w/:ws/settings/ext/<id>/<path>`: shown to whoever opens the workspace's settings. */
	settingsTabs?: WebTab[];
	/** `/w/:ws/p/:key/ext/<id>/<path>`. */
	projectTabs?: WebTab[];
	/** A project's layout `ext:<id>.<name>`, at `/w/:ws/p/:key/view/ext:<id>.<name>`. */
	layouts?: Array<{
		name: string;
		label: () => string;
		element: ComponentType<{ projectKey: string }>;
	}>;
	/** Below "Desarrollo" in a task. */
	taskSections?: Array<{
		id: string;
		element: ComponentType<{ taskId: string; projectId: string }>;
	}>;
	/**
	 * `ext.<id>.…` keys only: both languages in the chunk, or each one a function that brings it
	 * (its own file of the chunk), asked for only when that language is shown.
	 */
	messages?:
		| { es: Words; en: Words }
		| { es: () => Promise<Words>; en: () => Promise<Words> };
	/** Called with each of the module's live events (`ext`), with its `name` and `ids`. */
	invalidate?: (qc: QueryClient, ev: { name: string; ids: string[] }) => void;
}

/** The loaded module, its pieces already checked. */
export interface ActiveExtension {
	id: string;
	parts: WebParts;
}

export interface ExtensionState {
	/** The chunk this page started with finished loading, well or not. */
	settled: boolean;
	active: ActiveExtension | null;
}

const EMPTY: ExtensionState = { settled: false, active: null };
let state: ExtensionState = EMPTY;
const listeners = new Set<() => void>();

export function subscribeExtension(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export const extensionState = (): ExtensionState => state;
export const activeExtension = (): ActiveExtension | null => state.active;

/** The loader's answer: the module, or null when it could not be loaded. */
export function settleExtension(active: ActiveExtension | null): void {
	state = { settled: true, active };
	for (const l of listeners) l();
}

/** True when the loaded module brings `layout` (`ext:<id>.<name>`). */
export function extensionHasLayout(layout: string): boolean {
	const ext = state.active;
	return (
		ext?.parts.layouts?.some((l) => `ext:${ext.id}.${l.name}` === layout) ??
		false
	);
}

type Published = InstanceDTO["extension"];
/** The extension `/instance` named when this page first looked: the one it runs with. */
let pageExtension: { ext: Published } | undefined;
let started = false;

/** What this page loaded with; the first call (with what `/instance` says now) decides it. */
export function extensionOfThisPage(current: Published): Published {
	pageExtension ??= { ext: current };
	return pageExtension.ext;
}

const keyOf = (ext: Published) =>
	ext ? `${ext.id}@${ext.version}:${ext.web ?? ""}` : "";

/**
 * Mounted once by the shell (signed-in screens only): fetches the loader when
 * `/instance` names a chunk, and shows a notice that stays, with "Recargar",
 * once `/instance`, asked again (a reconnection, the window's focus, a
 * `theme` event), names another extension than the one this page runs with.
 */
export function useExtensionStarter(): void {
	const current = useInstance().data?.extension;
	const toast = useToast();
	const notice = useRef<number | null>(null);
	const key = current === undefined ? undefined : keyOf(current);
	// `current` is read through `key`: a new object with the same extension changes nothing.
	// biome-ignore lint/correctness/useExhaustiveDependencies: see above
	useEffect(() => {
		if (current === undefined) return;
		const page = extensionOfThisPage(current);
		if (page?.web && !started) {
			started = true;
			const chunk = { id: page.id, web: page.web };
			import("./loader")
				.then((loader) => loader.loadExtension(chunk))
				.catch(() => {
					console.warn("[extension] the loader did not load; no extension");
					settleExtension(null);
				});
		}
		const changed = keyOf(current) !== keyOf(page);
		if (changed && notice.current === null) {
			notice.current = toast.show({
				title: t("ext.reloadNotice.title"),
				description: t("ext.reloadNotice.description"),
				tone: "info",
				duration: Number.POSITIVE_INFINITY,
				action: {
					label: t("ext.reloadNotice.reload"),
					onSelect: () => window.location.reload(),
				},
			});
		} else if (!changed && notice.current !== null) {
			toast.dismiss(notice.current);
			notice.current = null;
		}
	}, [key, toast]);
}

/** Back to a page that has seen nothing (tests run many pages in one module scope). */
export function resetExtensionsForTests(): void {
	state = EMPTY;
	pageExtension = undefined;
	started = false;
	setExtensionMessages(null);
	setExtensionWordsLoader(null);
	for (const l of listeners) l();
}
