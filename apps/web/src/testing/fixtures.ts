import type {
	CommentDTO,
	CustomFieldDTO,
	InstanceDTO,
	InvitationDTO,
	LabelDTO,
	MemberDTO,
	MeUserDTO,
	ProjectDTO,
	Role,
	StatusDTO,
	TaskEventDTO,
	TaskSummaryDTO,
	TeamDTO,
	ThemeDTO,
	UserDTO,
	WorkspaceDTO,
} from "@ocicat/shared";
import {
	DEFAULT_ACCENT,
	DEFAULT_NOTIFY_PREFS,
	DEFAULT_PRIORITY_APPEARANCE,
	resolveTheme,
} from "@ocicat/shared";
import type { FakeCycle } from "./cycleHandlers";
import type { FakeMilestone } from "./milestoneHandlers";
import type { FakeTemplate } from "./templateHandlers";

export function makeUser(over: Partial<UserDTO> = {}): UserDTO {
	return {
		id: "u1",
		kind: "person",
		email: "ana@example.com",
		name: "Ana Perez",
		avatarUrl: null,
		locale: "es",
		theme: "system",
		density: "comfortable",
		contentWidth: "contained",
		taskView: "drawer",
		isInstanceAdmin: false,
		disabled: false,
		emailVerified: true,
		...over,
	};
}

export function makeMeUser(over: Partial<MeUserDTO> = {}): MeUserDTO {
	return {
		...makeUser(over),
		hasPassword: true,
		notifyPrefs: DEFAULT_NOTIFY_PREFS,
		...over,
	};
}

export function makeWorkspace(over: Partial<WorkspaceDTO> = {}): WorkspaceDTO {
	return {
		id: "w1",
		slug: "acme",
		name: "Acme",
		createdAt: 1_700_000_000_000,
		...over,
	};
}

export function makeMember(
	user: UserDTO,
	role: Role,
	teamIds: string[] = [],
): MemberDTO {
	return { user, role, teamIds, joinedAt: 1_700_000_000_000 };
}

export function makeTeam(over: Partial<TeamDTO> = {}): TeamDTO {
	return { id: "t1", name: "Design", memberIds: [], ...over };
}

export function makeInvitation(
	over: Partial<InvitationDTO> = {},
): InvitationDTO {
	return {
		id: "i1",
		workspaceId: "w1",
		email: "new@example.com",
		role: "member",
		teamIds: [],
		createdBy: "u1",
		createdAt: 1_700_000_000_000,
		expiresAt: 4_000_000_000_000,
		...over,
	};
}

export function makeInstance(over: Partial<InstanceDTO> = {}): InstanceDTO {
	return {
		name: "Acme HQ",
		setupDone: true,
		version: "0.0.0",
		apiVersion: 1,
		auth: { password: true, google: false, github: false, methods: [] },
		extension: null,
		branding: { showPoweredBy: true, appName: "Ocicat", mcpName: "ocicat" },
		mail: false,
		setupTokenRequired: false,
		timeZone: "UTC",
		...over,
	};
}

/**
 * What the server publishes for an accent: the resolved colors and the rest of the appearance. The
 * colors always follow `accent` and `tintBackgrounds` (any given are left out), so a theme spread
 * into a new one with another accent never keeps the old colors.
 */
export function makeTheme({
	colors: _colors,
	adjusted: _adjusted,
	...over
}: Partial<ThemeDTO> = {}): ThemeDTO {
	const accent = over.accent ?? DEFAULT_ACCENT;
	const tintBackgrounds = over.tintBackgrounds ?? true;
	const { colors, adjusted } = resolveTheme(accent, { tint: tintBackgrounds });
	return {
		version: 0,
		workspaceId: null,
		name: "Acme HQ",
		accent,
		logo: { light: null, dark: null },
		favicon: null,
		loginImage: null,
		loadingAnimation: null,
		priorities: DEFAULT_PRIORITY_APPEARANCE,
		weekStartsOn: 1,
		...over,
		tintBackgrounds,
		colors,
		adjusted,
	};
}

export function makeProject(over: Partial<ProjectDTO> = {}): ProjectDTO {
	return {
		id: "p1",
		workspaceId: "w1",
		key: "PUL",
		name: "Ocicat",
		color: "green",
		icon: "rocket",
		description: "The team board",
		visibility: "workspace",
		archivedAt: null,
		createdAt: 1_700_000_000_000,
		...over,
	};
}

export function makeStatus(over: Partial<StatusDTO> = {}): StatusDTO {
	return {
		id: "s1",
		projectId: "p1",
		name: "Por hacer",
		category: "unstarted",
		color: "gray",
		position: "a0",
		taskCount: 0,
		wipLimit: null,
		...over,
	};
}

/** The five default statuses of a project, in order. `taskCount` is filled by the fake server. */
export function makeStatuses(projectId: string): StatusDTO[] {
	const base = [
		["Por hacer", "unstarted", "gray"],
		["En curso", "started", "amber"],
		["En revisión", "started", "violet"],
		["Hecho", "done", "green"],
		["Cancelado", "canceled", "gray"],
	] as const;
	return base.map(([name, category, color], i) =>
		makeStatus({
			id: `${projectId}-s${i + 1}`,
			projectId,
			name,
			category,
			color,
			position: `a${i}`,
		}),
	);
}

/** A select field "Client" with two options; override `kind`, `options`... for other kinds. */
export function makeField(over: Partial<CustomFieldDTO> = {}): CustomFieldDTO {
	return {
		id: "f1",
		projectId: "p1",
		name: "Client",
		kind: "select",
		position: "a0",
		options: [
			{ id: "o1", name: "ACME", color: "blue" },
			{ id: "o2", name: "Globex", color: "green" },
		],
		...over,
	};
}

/** A template "Bug report" of project p1 as stored (the fake sanitizes it when it is read). */
export function makeTemplate(over: Partial<FakeTemplate> = {}): FakeTemplate {
	return {
		id: "tp1",
		projectId: "p1",
		name: "Bug report",
		createdBy: "u1",
		updatedAt: 1_700_000_000_000,
		...over,
		body: {
			type: "task",
			title: "Error: ",
			description: "Steps to reproduce",
			priority: "high",
			labelIds: [],
			assigneeIds: [],
			estimate: null,
			fields: {},
			subtasks: ["Reproduce", "Fix"],
			...over.body,
		},
	};
}

/** Cycle 1 of project p1, open; give it `number`, dates and the rest to make others (`id` follows the number). */
export function makeCycle(over: Partial<FakeCycle> = {}): FakeCycle {
	const number = over.number ?? 1;
	return {
		id: `cy${number}`,
		projectId: "p1",
		number,
		name: null,
		startDate: "2026-01-01",
		endDate: "2026-01-14",
		closedAt: null,
		summary: null,
		...over,
	};
}

/** An open milestone "Beta" of workspace w1; give it `id`, `name` and the rest to make others. */
export function makeMilestone(
	over: Partial<FakeMilestone> = {},
): FakeMilestone {
	return {
		id: "m1",
		workspaceId: "w1",
		name: "Beta",
		description: "",
		targetDate: null,
		closedAt: null,
		...over,
	};
}

export function makeLabel(over: Partial<LabelDTO> = {}): LabelDTO {
	return { id: "l1", workspaceId: "w1", name: "Bug", color: "red", ...over };
}

export function makeTask(over: Partial<TaskSummaryDTO> = {}): TaskSummaryDTO {
	const number = over.number ?? 1;
	return {
		id: `t${number}`,
		ref: `PUL-${number}`,
		number,
		projectId: "p1",
		title: `Task ${number}`,
		statusId: "p1-s1",
		priority: "none",
		assigneeIds: [],
		primaryAssigneeId: null,
		labelIds: [],
		estimate: null,
		startDate: null,
		dueDate: null,
		parentId: null,
		type: "task",
		epicId: null,
		parentEpicId: null,
		cycleId: null,
		milestoneId: null,
		subtasks: { total: 0, done: 0 },
		rank: `r${String(number).padStart(4, "0")}`,
		createdAt: 1_700_000_000_000,
		updatedAt: 1_700_000_000_000,
		completedAt: null,
		...over,
	};
}

export function makeComment(over: Partial<CommentDTO> = {}): CommentDTO {
	return {
		id: "c000001",
		taskId: "t1",
		authorId: "u1",
		body: "A comment",
		createdAt: 1_700_000_000_000,
		editedAt: null,
		mentionIds: [],
		reactions: [],
		...over,
	};
}

export function makeEvent(over: Partial<TaskEventDTO> = {}): TaskEventDTO {
	return {
		id: "e000001",
		taskId: "t1",
		actorId: "u1",
		via: "web",
		clientName: null,
		kind: "created",
		data: {},
		createdAt: 1_700_000_000_000,
		...over,
	};
}
