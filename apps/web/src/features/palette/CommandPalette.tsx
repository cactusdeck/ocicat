import type { ProjectDTO, TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import {
	type KeyboardEvent,
	type RefObject,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { useMatch, useNavigate } from "react-router";
import { useProjects } from "../../api/projects";
import { useTaskSearch } from "../../api/search";
import { useViews } from "../../api/views";
import { useT } from "../../i18n";
import { readLastLayout, workspacePage } from "../../storage/lastLayout";
import { colorVars, Dialog, PriorityIcon, Spinner } from "../../ui";
import { PROJECT_ICON_COMPONENTS } from "../../ui/icons";
import { ProjectBadge } from "../projects/ProjectBadge";
import { useShell } from "../shell/ShellContext";
import { useAccountActions } from "../shell/useAccountActions";
import {
	buildCommands,
	COMMAND_GROUPS,
	type Command,
	filterCommands,
} from "./commands";
import styles from "./Palette.module.css";
import { hasShortcut, runShortcut } from "./useShortcuts";

/** How long typing pauses before the tasks are searched. */
const SEARCH_DELAY_MS = 250;
const MAX_TASKS = 8;
const REFERENCE = /^[a-z][a-z0-9]*-\d+$/i;

const optionIdOf = (list: string, id: string) => `${list}-${id}`;

/** Only the palette's chunk contains this: the bundle check looks for it in the initial JavaScript. */
export const CHUNK_MARKER = "pulso-command-palette";

type Item =
	| { kind: "command"; id: string; group: string; command: Command }
	| { kind: "task"; id: string; group: string; task: TaskSummaryDTO };

/**
 * The command palette (⌘K / Ctrl K): a dialog with a combobox. Empty, it lists what can be done
 * here and where to go; typing narrows the commands and searches the tasks of the workspace.
 * Enter runs the highlighted one, Escape closes and gives the focus back.
 */
export default function CommandPalette({
	open,
	onOpenChange,
	returnFocusTo,
	onNewTask,
	onHelp,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	returnFocusTo?: RefObject<HTMLElement | null>;
	onNewTask(): void;
	onHelp(): void;
}) {
	const t = useT();
	// What the chosen item does once the dialog has closed and given the focus back.
	const after = useRef<(() => void) | null>(null);
	const runAfter = () => {
		const job = after.current;
		after.current = null;
		job?.();
	};
	return (
		<Dialog
			bare
			open={open}
			onOpenChange={onOpenChange}
			title={t("palette.title")}
			{...(returnFocusTo ? { returnFocusTo } : {})}
			afterClose={runAfter}
		>
			<Body
				data-chunk={CHUNK_MARKER}
				onChoose={(job) => {
					after.current = job;
					onOpenChange(false);
					// If nothing hands the focus back (the opener is gone), the job still runs.
					setTimeout(runAfter, 400);
				}}
				onNewTask={onNewTask}
				onHelp={onHelp}
			/>
		</Dialog>
	);
}

function Body({
	onChoose,
	onNewTask,
	onHelp,
	...rest
}: {
	onChoose(job: () => void): void;
	onNewTask(): void;
	onHelp(): void;
	"data-chunk": string;
}) {
	const t = useT();
	const navigate = useNavigate();
	const { me, workspace, isAdmin, isGuest } = useShell();
	const account = useAccountActions();
	const listId = useId();
	const [query, setQuery] = useState("");
	const [searched, setSearched] = useState("");
	const [active, setActive] = useState(0);
	const listRef = useRef<HTMLDivElement>(null);
	const workspaceId = workspace?.id ?? "";
	const slug = workspace?.slug ?? "";

	const projectKey = useMatch("/w/:ws/p/:key/*")?.params.key;
	const projects = useProjects(workspace?.id);
	const readable = useMemo(() => projects.data ?? [], [projects.data]);
	const project = projectKey
		? readable.find((p) => p.key === projectKey)
		: undefined;
	const projectViews = useViews(
		{ workspaceId, projectId: project?.id },
		{ enabled: project !== undefined },
	);
	const workspaceViews = useViews({ workspaceId });

	// The text goes to the server 250 ms after the last key; clearing it is immediate.
	const text = query.trim();
	useEffect(() => {
		if (text === "") return setSearched("");
		const timer = setTimeout(() => setSearched(text), SEARCH_DELAY_MS);
		return () => clearTimeout(timer);
	}, [text]);
	const found = useTaskSearch(
		{ workspace: workspace as NonNullable<typeof workspace> },
		{
			filter: { conditions: [], ...(searched ? { q: searched } : {}) },
			sort: { field: "updatedAt", dir: "desc" },
		},
		undefined,
		{ enabled: workspace !== null && searched !== "" },
	);
	const settled = text === searched && !found.isFetching;

	const commands = useMemo(
		() =>
			workspace
				? buildCommands({
						t,
						slug,
						isGuest,
						isAdmin,
						isInstanceAdmin: me.user.isInstanceAdmin,
						hasInbox: me.workspaces.some(
							(w) => w.workspace.id === workspace.id,
						),
						project,
						projects: readable,
						projectViews: projectViews.data ?? [],
						workspaceViews: workspaceViews.data ?? [],
						otherWorkspaces: me.workspaces
							.filter((w) => w.workspace.id !== workspace.id)
							.map((w) => ({ slug: w.workspace.slug, name: w.workspace.name })),
						account,
						navigate: (path) => navigate(path),
						rememberedLayout: (kind) =>
							readLastLayout(workspacePage(workspace.id, kind)) ?? "list",
						has: hasShortcut,
						run: runShortcut,
						openNewTask: onNewTask,
						openHelp: onHelp,
					})
				: [],
		[
			t,
			slug,
			isGuest,
			isAdmin,
			me,
			project,
			readable,
			projectViews.data,
			workspaceViews.data,
			workspace,
			account,
			navigate,
			onNewTask,
			onHelp,
		],
	);

	const items = useMemo<Item[]>(() => {
		const matching = filterCommands(commands, query);
		const ordered =
			text === ""
				? [...matching].sort(
						(a, b) =>
							COMMAND_GROUPS.indexOf(a.group) - COMMAND_GROUPS.indexOf(b.group),
					)
				: matching;
		const toItem = (command: Command): Item => ({
			kind: "command",
			id: `c-${command.id}`,
			group: command.group,
			command,
		});
		// The tasks found belong to the text searched: until the pause is over they are not offered.
		const tasks =
			text === searched
				? (found.data?.pages[0]?.items ?? []).slice(0, MAX_TASKS)
				: [];
		const exact = REFERENCE.test(text)
			? tasks.find((task) => task.ref.toLowerCase() === text.toLowerCase())
			: undefined;
		const toTask = (task: TaskSummaryDTO, group: string): Item => ({
			kind: "task",
			id: `t-${task.id}`,
			group,
			task,
		});
		return [
			...(exact ? [toTask(exact, "reference")] : []),
			...ordered.map(toItem),
			...tasks
				.filter((task) => task !== exact)
				.map((task) => toTask(task, "tasks")),
		];
	}, [commands, query, text, searched, found.data]);

	// A new query starts again at the top; the list under the cursor can also shrink.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the query is the trigger
	useEffect(() => setActive(0), [query]);
	const current = Math.min(active, Math.max(items.length - 1, 0));
	const currentItem = items[current];
	useEffect(() => {
		if (!currentItem) return;
		document
			.getElementById(`${listId}-${currentItem.id}`)
			?.scrollIntoView({ block: "nearest" });
	}, [currentItem, listId]);

	const projectOf = (id: string): ProjectDTO | undefined =>
		readable.find((p) => p.id === id);

	function choose(item: Item) {
		if (item.kind === "command") onChoose(item.command.run);
		else onChoose(() => navigate(`/w/${slug}/t/${item.task.ref}`));
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.nativeEvent.isComposing) return;
		const last = items.length - 1;
		switch (event.key) {
			case "ArrowDown":
				setActive(current >= last ? 0 : current + 1);
				break;
			case "ArrowUp":
				setActive(current <= 0 ? Math.max(last, 0) : current - 1);
				break;
			case "Home":
				setActive(0);
				break;
			case "End":
				setActive(Math.max(last, 0));
				break;
			case "Enter":
				if (currentItem) choose(currentItem);
				break;
			default:
				return;
		}
		event.preventDefault();
	}

	// Consecutive items of one group share a heading.
	const runs: { group: string; items: Item[] }[] = [];
	for (const item of items) {
		const last = runs.at(-1);
		if (last?.group === item.group) last.items.push(item);
		else runs.push({ group: item.group, items: [item] });
	}
	const groupLabel = (group: string) =>
		t(
			group === "reference"
				? "palette.group.reference"
				: (`palette.group.${group}` as "palette.group.actions"),
		);

	return (
		<div className={styles.palette} {...rest}>
			<input
				// biome-ignore lint/a11y/noAutofocus: the palette opens to be typed into
				autoFocus
				type="text"
				role="combobox"
				className={styles.input}
				value={query}
				placeholder={t("palette.input")}
				aria-label={t("palette.input")}
				aria-expanded="true"
				aria-controls={listId}
				aria-autocomplete="list"
				aria-activedescendant={
					currentItem ? optionIdOf(listId, currentItem.id) : undefined
				}
				autoComplete="off"
				spellCheck={false}
				onChange={(e) => setQuery(e.target.value)}
				onKeyDown={onKeyDown}
			/>
			<div
				ref={listRef}
				id={listId}
				role="listbox"
				aria-label={t("palette.results")}
				className={styles.list}
			>
				{runs.map((run, r) => {
					const headingId = `${listId}-h${r}`;
					return (
						// biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox
						<div
							key={`${run.group}-${run.items[0]?.id}`}
							role="group"
							aria-labelledby={headingId}
						>
							<div id={headingId} className={styles.heading}>
								{groupLabel(run.group)}
							</div>
							{run.items.map((item) => {
								const selected = item === currentItem;
								const id = optionIdOf(listId, item.id);
								return (
									// biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard goes through the combobox
									<div
										key={item.id}
										id={id}
										role="option"
										aria-selected={selected}
										tabIndex={-1}
										className={styles.option}
										data-active={selected || undefined}
										onMouseMove={() => setActive(items.indexOf(item))}
										onClick={() => choose(item)}
									>
										{item.kind === "command" ? (
											<CommandRow command={item.command} />
										) : (
											<TaskRow
												task={item.task}
												project={projectOf(item.task.projectId)}
											/>
										)}
									</div>
								);
							})}
						</div>
					);
				})}
			</div>
			{items.length === 0 && text !== "" && settled ? (
				<p className={styles.empty}>{t("palette.empty", { query: text })}</p>
			) : null}
			{text !== "" && !settled ? (
				<p className={styles.searching}>
					<Spinner size={14} />
					{t("palette.searching")}
				</p>
			) : null}
			<output className={styles.srOnly}>
				{text !== "" && settled
					? t("palette.count", { count: items.length })
					: ""}
			</output>
		</div>
	);
}

function CommandRow({ command }: { command: Command }) {
	const Glyph = command.project
		? PROJECT_ICON_COMPONENTS[command.project.icon]
		: null;
	return (
		<>
			{command.project && Glyph ? (
				<span
					className={styles.tile}
					style={colorVars(command.project.color)}
					aria-hidden="true"
				>
					<Glyph size={14} />
				</span>
			) : null}
			<span className={styles.label}>{command.label}</span>
			{command.hint ? <kbd className={styles.hint}>{command.hint}</kbd> : null}
		</>
	);
}

function TaskRow({
	task,
	project,
}: {
	task: TaskSummaryDTO;
	project: ProjectDTO | undefined;
}) {
	const t = useT();
	return (
		<>
			<span className={styles.ref}>{task.ref}</span>
			<span className={styles.priority} aria-hidden="true">
				<PriorityIcon priority={task.priority} size={14} />
			</span>
			<span className={styles.label}>{task.title}</span>
			{project ? (
				<span
					className={styles.project}
					title={t("palette.task.in", { project: project.name })}
				>
					<ProjectBadge project={project} />
				</span>
			) : null}
		</>
	);
}
