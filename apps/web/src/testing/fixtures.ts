import type {
	InstanceDTO,
	InvitationDTO,
	MemberDTO,
	MeUserDTO,
	ProjectDTO,
	Role,
	TeamDTO,
	UserDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";

export function makeUser(over: Partial<UserDTO> = {}): UserDTO {
	return {
		id: "u1",
		kind: "person",
		email: "ana@example.com",
		name: "Ana Pérez",
		avatarUrl: null,
		locale: "es",
		theme: "system",
		isInstanceAdmin: false,
		disabled: false,
		emailVerified: true,
		...over,
	};
}

export function makeMeUser(over: Partial<MeUserDTO> = {}): MeUserDTO {
	return { ...makeUser(over), hasPassword: true, ...over };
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
	return { id: "t1", name: "Diseño", memberIds: [], ...over };
}

export function makeInvitation(
	over: Partial<InvitationDTO> = {},
): InvitationDTO {
	return {
		id: "i1",
		workspaceId: "w1",
		email: "nuevo@example.com",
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
		auth: { password: true, google: false, github: false },
		mail: false,
		setupTokenRequired: false,
		...over,
	};
}

export function makeProject(over: Partial<ProjectDTO> = {}): ProjectDTO {
	return {
		id: "p1",
		workspaceId: "w1",
		key: "PUL",
		name: "Pulso",
		color: "green",
		icon: "rocket",
		description: "El tablero del equipo",
		visibility: "workspace",
		archivedAt: null,
		createdAt: 1_700_000_000_000,
		...over,
	};
}
