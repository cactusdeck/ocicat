import type { InstanceDTO } from "@cactusdeck/pulso-shared";
import type { QueryClient } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { useEffect, useRef } from "react";
import { useInstance } from "../api/queries";
import { setExtensionMessages, t } from "../i18n";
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
}

/** A tab of Administración, Ajustes or a project, with its page at `<path>`. */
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
	/** `/admin/ext/<id>/<path>` (installation admins only, as the rest of Administración). */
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
	/** `ext.<id>.…` keys only. */
	messages?: { es: Record<string, string>; en: Record<string, string> };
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
	for (const l of listeners) l();
}
