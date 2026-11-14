import {
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useMemo,
	useRef,
	useState,
} from "react";
import { useMatch, useNavigate } from "react-router";
import type { MenuSelectContext } from "../../ui";
import { useShell } from "../shell/ShellContext";
import { PaletteContext, type PaletteValue } from "./PaletteContext";
import { useShortcut, useShortcutHost } from "./useShortcuts";

// None of these is needed until the first use; the palette is the heaviest.
const CommandPalette = lazy(() => import("./CommandPalette"));
const ShortcutsDialog = lazy(() => import("./ShortcutsDialog"));
const NewTaskFlow = lazy(() => import("./NewTaskFlow"));

/**
 * The keyboard of the app: listens for shortcuts, answers the ones that belong to the whole shell
 * (the palette, the help, going to a page, a new task) and loads the palette, the help and the
 * "new task" flow the first time they are asked for. Inside the shell, around the page.
 */
export function PaletteHost({ children }: { children: ReactNode }) {
	useShortcutHost();
	const { workspace, isGuest, asInstanceAdmin } = useShell();
	// An installation admin looking into a space they are not in has no inbox there.
	const hasInbox = !asInstanceAdmin;
	const navigate = useNavigate();
	const projectKey = useMatch("/w/:ws/p/:key/*")?.params.key;
	const slug = workspace?.slug;
	const [palette, setPalette] = useState<"closed" | "open">("closed");
	const [paletteLoaded, setPaletteLoaded] = useState(false);
	const [help, setHelp] = useState(false);
	const [newTask, setNewTask] = useState(false);
	/** Where focus goes when something opened from a menu closes. */
	const returnFocusTo = useRef<HTMLElement | null>(null);

	const openPalette = useCallback((from?: MenuSelectContext) => {
		returnFocusTo.current = from?.triggerRef.current ?? null;
		setPaletteLoaded(true);
		setPalette("open");
	}, []);
	const openHelp = useCallback((from?: MenuSelectContext) => {
		returnFocusTo.current = from?.triggerRef.current ?? null;
		setHelp(true);
	}, []);
	const value = useMemo<PaletteValue>(
		() => ({ openPalette, openHelp }),
		[openPalette, openHelp],
	);

	useShortcut(
		"palette",
		() => (palette === "open" ? setPalette("closed") : openPalette()),
		slug !== undefined,
	);
	useShortcut("help", () => openHelp(), slug !== undefined);
	useShortcut(
		"new-task",
		() => setNewTask(true),
		slug !== undefined && !isGuest,
	);
	const go = (path: string) => () => navigate(path);
	useShortcut("go-projects", go(`/w/${slug}`), slug !== undefined);
	useShortcut(
		"go-inbox",
		go(`/w/${slug}/inbox`),
		slug !== undefined && hasInbox,
	);
	useShortcut("go-my", go(`/w/${slug}/my`), slug !== undefined);
	useShortcut("go-all", go(`/w/${slug}/tasks`), slug !== undefined);
	useShortcut(
		"go-board",
		go(`/w/${slug}/p/${projectKey}/board`),
		slug !== undefined && projectKey !== undefined,
	);
	useShortcut(
		"go-list",
		go(`/w/${slug}/p/${projectKey}/list`),
		slug !== undefined && projectKey !== undefined,
	);

	return (
		<PaletteContext.Provider value={value}>
			{children}
			{workspace && paletteLoaded ? (
				<Suspense fallback={null}>
					<CommandPalette
						open={palette === "open"}
						onOpenChange={(open) => setPalette(open ? "open" : "closed")}
						returnFocusTo={returnFocusTo}
						onNewTask={() => setNewTask(true)}
						onHelp={() => openHelp()}
					/>
				</Suspense>
			) : null}
			{help ? (
				<Suspense fallback={null}>
					<ShortcutsDialog
						open
						onOpenChange={setHelp}
						returnFocusTo={returnFocusTo}
					/>
				</Suspense>
			) : null}
			{newTask ? (
				<Suspense fallback={null}>
					<NewTaskFlow
						projectKey={projectKey}
						onClose={() => setNewTask(false)}
					/>
				</Suspense>
			) : null}
		</PaletteContext.Provider>
	);
}
