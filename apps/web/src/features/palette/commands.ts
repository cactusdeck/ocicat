import type { ProjectDTO, ThemePref, ViewDTO } from "@cactusdeck/pulso-shared";
import { extensionHasLayout } from "../../extensions/registry";
import type { Locale, MessageKey } from "../../i18n";
import { formatKeys } from "../../ui/shortcutKeys";
import {
	projectDefaultsOf,
	WORKSPACE_BOARD_DEFAULTS,
	WORKSPACE_DEFAULTS,
} from "../views/defaults";
import { layoutSegment, openableLayout, writeView } from "../views/viewState";
import { keysOf, type ShortcutId } from "./shortcuts";

/** Command groups, in the order the palette lists them. */
export const COMMAND_GROUPS = [
	"actions",
	"navigation",
	"projects",
	"views",
	"settings",
	"preferences",
	"workspaces",
] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export interface Command {
	id: string;
	label: string;
	/** The keys that do the same, drawn at the right. */
	hint?: string;
	group: CommandGroup;
	/** Extra words that find it ("ajustes" for the members page). */
	keywords?: string;
	/** A project's command is drawn with the project's colour and icon. */
	project?: ProjectDTO;
	run(): void;
}

export interface CommandContext {
	t(key: MessageKey, params?: Record<string, string | number>): string;
	slug: string;
	isGuest: boolean;
	isAdmin: boolean;
	isInstanceAdmin: boolean;
	/** The person belongs to the workspace (an installation admin looking in does not: no inbox there). */
	hasInbox: boolean;
	/** The project whose pages are open, if any. */
	project: ProjectDTO | undefined;
	/** The active projects the person can read. */
	projects: readonly ProjectDTO[];
	projectViews: readonly ViewDTO[];
	workspaceViews: readonly ViewDTO[];
	/** The other workspaces the person belongs to. */
	otherWorkspaces: readonly { slug: string; name: string }[];
	account: {
		theme: ThemePref;
		locale: Locale;
		setTheme(theme: ThemePref): void;
		setLanguage(locale: Locale): void;
		signOut(): void;
	};
	navigate(path: string): void;
	/** The layout last used on "Mis tareas" or "Todas las tareas" (the list when left out). */
	rememberedLayout?(kind: "mine" | "all"): "list" | "board";
	/** Whether a page registered an answer for the shortcut (the filter bar's `/` and `f`). */
	has(id: ShortcutId): boolean;
	run(id: ShortcutId): void;
	openNewTask(): void;
	openHelp(): void;
}

const keys = (id: ShortcutId) => formatKeys(keysOf(id));

/** Where a saved view lives: its page, with its filter and its id in the address. */
export function viewHref(
	slug: string,
	view: ViewDTO,
	project: ProjectDTO | undefined,
): string {
	if (project) {
		const layout = openableLayout(view.config.layout, extensionHasLayout);
		const query = writeView(
			view.config,
			projectDefaultsOf(layout),
			new URLSearchParams({ view: view.id }),
		);
		return `/w/${slug}/p/${project.key}/${layoutSegment(layout)}?${query.toString()}`;
	}
	const board = view.config.layout === "board";
	const query = writeView(
		view.config,
		board ? WORKSPACE_BOARD_DEFAULTS.all : WORKSPACE_DEFAULTS.all,
		new URLSearchParams({ view: view.id }),
	);
	return `/w/${slug}/tasks${board ? "/board" : ""}?${query.toString()}`;
}

/**
 * Everything the palette can do for this person, here: only what is allowed (a guest has no "new
 * task" and no settings pages) and, for the page-bound ones, only what the open page can answer.
 */
export function buildCommands(ctx: CommandContext): Command[] {
	const { t, slug, project } = ctx;
	const base = `/w/${slug}`;
	const go = (path: string) => () => ctx.navigate(path);
	const list: Command[] = [];
	const add = (command: Command) => list.push(command);

	const openProject =
		project && project.archivedAt === null ? project : undefined;
	const canCreate =
		!ctx.isGuest &&
		(openProject !== undefined ||
			ctx.projects.some((p) => p.archivedAt === null));
	if (canCreate)
		add({
			id: "new-task",
			label: t("tasks.new"),
			hint: keys("new-task"),
			group: "actions",
			run: ctx.openNewTask,
		});
	if (ctx.has("focus-search"))
		add({
			id: "focus-search",
			label: t("shortcut.focusSearch"),
			hint: keys("focus-search"),
			group: "actions",
			run: () => ctx.run("focus-search"),
		});
	if (ctx.has("add-filter"))
		add({
			id: "add-filter",
			label: t("filter.add"),
			hint: keys("add-filter"),
			group: "actions",
			run: () => ctx.run("add-filter"),
		});

	add({
		id: "go-projects",
		label: t("palette.cmd.projects"),
		hint: keys("go-projects"),
		group: "navigation",
		run: go(base),
	});
	if (ctx.hasInbox)
		add({
			id: "go-inbox",
			label: t("palette.cmd.inbox"),
			hint: keys("go-inbox"),
			group: "navigation",
			run: go(`${base}/inbox`),
		});
	add({
		id: "go-my",
		label: t("palette.cmd.my"),
		hint: keys("go-my"),
		group: "navigation",
		run: () =>
			ctx.navigate(
				`${base}/my${ctx.rememberedLayout?.("mine") === "board" ? "/board" : ""}`,
			),
	});
	add({
		id: "go-all",
		label: t("palette.cmd.all"),
		hint: keys("go-all"),
		group: "navigation",
		run: () =>
			ctx.navigate(
				`${base}/tasks${ctx.rememberedLayout?.("all") === "board" ? "/board" : ""}`,
			),
	});
	if (project) {
		add({
			id: "go-board",
			label: t("palette.cmd.board"),
			hint: keys("go-board"),
			group: "navigation",
			run: go(`${base}/p/${project.key}/board`),
		});
		add({
			id: "go-list",
			label: t("palette.cmd.list"),
			hint: keys("go-list"),
			group: "navigation",
			run: go(`${base}/p/${project.key}/list`),
		});
	}

	for (const p of ctx.projects)
		add({
			id: `project-${p.id}`,
			label: t("palette.cmd.project", { name: p.name }),
			keywords: p.key,
			group: "projects",
			project: p,
			run: go(`${base}/p/${p.key}`),
		});

	for (const view of ctx.projectViews)
		add({
			id: `view-${view.id}`,
			label: t("palette.cmd.view", { name: view.name }),
			group: "views",
			run: go(viewHref(slug, view, project)),
		});
	for (const view of ctx.workspaceViews)
		add({
			id: `view-${view.id}`,
			label: t("palette.cmd.view", { name: view.name }),
			group: "views",
			run: go(viewHref(slug, view, undefined)),
		});

	if (!ctx.isGuest) {
		if (ctx.isAdmin)
			add({
				id: "settings-workspace",
				label: t("palette.cmd.workspaceSettings"),
				keywords: t("shell.nav.settings"),
				group: "settings",
				run: go(`${base}/settings/workspace`),
			});
		add({
			id: "settings-members",
			label: t("palette.cmd.members"),
			keywords: t("shell.nav.settings"),
			group: "settings",
			run: go(`${base}/settings/members`),
		});
		add({
			id: "settings-teams",
			label: t("palette.cmd.teams"),
			keywords: t("shell.nav.settings"),
			group: "settings",
			run: go(`${base}/settings/teams`),
		});
		add({
			id: "settings-labels",
			label: t("palette.cmd.labels"),
			keywords: t("shell.nav.settings"),
			group: "settings",
			run: go(`${base}/settings/labels`),
		});
		if (ctx.isAdmin)
			add({
				id: "settings-invitations",
				label: t("palette.cmd.invitations"),
				keywords: t("shell.nav.settings"),
				group: "settings",
				run: go(`${base}/settings/invitations`),
			});
		if (openProject) {
			const root = `${base}/p/${openProject.key}/settings`;
			add({
				id: "project-settings",
				label: t("palette.cmd.projectSettings"),
				group: "settings",
				run: go(root),
			});
			add({
				id: "project-statuses",
				label: t("palette.cmd.projectStatuses"),
				group: "settings",
				run: go(`${root}/statuses`),
			});
			add({
				id: "project-access",
				label: t("palette.cmd.projectAccess"),
				group: "settings",
				run: go(`${root}/access`),
			});
		}
	}
	add({
		id: "settings-profile",
		label: t("palette.cmd.profile"),
		keywords: t("shell.nav.settings"),
		group: "settings",
		run: go("/settings/profile"),
	});
	if (ctx.isInstanceAdmin)
		add({
			id: "settings-admin",
			label: t("palette.cmd.admin"),
			group: "settings",
			run: go("/admin/people"),
		});

	for (const theme of ["light", "dark", "system"] as const)
		if (ctx.account.theme !== theme)
			add({
				id: `theme-${theme}`,
				label: t(`palette.cmd.theme.${theme}`),
				keywords: t("shell.user.theme"),
				group: "preferences",
				run: () => ctx.account.setTheme(theme),
			});
	for (const locale of ["es", "en"] as const)
		if (ctx.account.locale !== locale)
			add({
				id: `locale-${locale}`,
				label: t("palette.cmd.language", { name: t(`locale.${locale}`) }),
				keywords: t("shell.user.language"),
				group: "preferences",
				run: () => ctx.account.setLanguage(locale),
			});
	add({
		id: "help",
		label: t("shortcut.help"),
		hint: keys("help"),
		group: "preferences",
		run: ctx.openHelp,
	});
	add({
		id: "logout",
		label: t("shell.user.logout"),
		group: "preferences",
		run: ctx.account.signOut,
	});

	for (const other of ctx.otherWorkspaces)
		add({
			id: `workspace-${other.slug}`,
			label: t("palette.cmd.workspace", { name: other.name }),
			group: "workspaces",
			run: go(`/w/${other.slug}`),
		});
	return list;
}

const plain = (s: string) =>
	s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The commands that contain every word typed (accents and case aside), the ones that start with it first. */
export function filterCommands(
	commands: readonly Command[],
	query: string,
): Command[] {
	const words = plain(query).split(/\s+/).filter(Boolean);
	if (words.length === 0) return [...commands];
	const ranked: { command: Command; score: number; at: number }[] = [];
	commands.forEach((command, at) => {
		const label = plain(command.label);
		const haystack = `${label} ${plain(command.keywords ?? "")}`;
		if (!words.every((w) => haystack.includes(w))) return;
		const first = words[0] as string;
		const score = label.startsWith(first)
			? 0
			: label.split(/[\s:]+/).some((w) => w.startsWith(first))
				? 1
				: 2;
		ranked.push({ command, score, at });
	});
	ranked.sort((a, b) => a.score - b.score || a.at - b.at);
	return ranked.map((r) => r.command);
}
