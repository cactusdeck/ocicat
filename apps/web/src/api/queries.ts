import type {
	AcceptInvitationInput,
	ChangePasswordInput,
	CreateInvitationInput,
	InstanceDTO,
	InvitationDTO,
	InvitationPreviewDTO,
	LoginInput,
	MeDTO,
	MemberDTO,
	MeUserDTO,
	OcicatJson,
	ResetConfirmInput,
	ResetRequestInput,
	Role,
	SetupInput,
	TeamDTO,
	ThemeDTO,
	UpdateProfileInput,
	UpdateWorkspaceInput,
	UserDTO,
	WorkspaceDTO,
} from "@ocicat/shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { setAppName } from "../i18n";
import {
	readLastWorkspace,
	writeLastWorkspace,
} from "../storage/lastWorkspace";
import { ApiError, api, publicGet } from "./client";

export const queryKeys = {
	instance: ["instance"] as const,
	me: ["me"] as const,
	members: (ws: string) => ["workspaces", ws, "members"] as const,
	teams: (ws: string) => ["workspaces", ws, "teams"] as const,
	invitations: (ws: string) => ["workspaces", ws, "invitations"] as const,
	invitation: (token: string) => ["invitation", token] as const,
	/** `/.well-known/ocicat.json`: public and about the installation, so it outlives a change of person. */
	ocicatJson: ["ocicat-json"] as const,
	workspaceTheme: (ws: string) => ["workspaces", ws, "theme"] as const,
};

/** Never retry a 4xx (it will not change); retry network/5xx twice. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
	if (error instanceof ApiError && error.status >= 400 && error.status < 500)
		return false;
	return failureCount < 2;
}

type Shared = typeof import("@ocicat/shared");
type Schema = { parse(value: unknown): unknown };

/**
 * Responses are checked against the shared DTO schemas in development and tests only:
 * the branch is a build-time constant, so production ships neither the check nor zod for it.
 */
export async function checked<T>(
	data: T,
	pick: (shared: Shared) => Schema,
): Promise<T> {
	if (import.meta.env.DEV) {
		pick(await import("@ocicat/shared")).parse(data);
	}
	return data;
}

const fail = (what: string): never => {
	throw new Error(`Unexpected ${what} response`);
};
/** `{ user, workspace }`, as setup and accepting an invitation answer. */
const userAndWorkspace = (s: Shared): Schema => ({
	parse(value) {
		const v = value as { user?: unknown; workspace?: unknown };
		s.UserDTO.parse(v.user);
		s.WorkspaceDTO.parse(v.workspace);
	},
});

export const get = <T>(path: string, signal: AbortSignal) =>
	api<T>("GET", path, undefined, { signal });

// ---- queries ----

export function useInstance() {
	return useQuery({
		queryKey: queryKeys.instance,
		queryFn: async ({ signal }) => {
			const instance = await checked(
				await get<InstanceDTO>("/instance", signal),
				(s) => s.InstanceDTO,
			);
			// Before the data arrives, so that the first screen already has the name.
			setAppName(instance.branding.appName);
			return instance;
		},
	});
}

/** What the installation publishes without a session: its name, theme, MCP address and sign-in methods. */
export function useOcicatJson() {
	return useQuery({
		queryKey: queryKeys.ocicatJson,
		queryFn: async ({ signal }) =>
			checked(
				await publicGet<OcicatJson>("/.well-known/ocicat.json", signal),
				(s) => s.OcicatJson,
			),
	});
}

/** The theme of one workspace: the installation's, with the space's own accent and logos on top. */
export function useWorkspaceTheme(workspaceId: string | undefined) {
	return useQuery({
		queryKey: queryKeys.workspaceTheme(workspaceId ?? ""),
		enabled: Boolean(workspaceId),
		queryFn: async ({ signal }) =>
			checked(
				await get<ThemeDTO>(
					`/workspaces/${encodeURIComponent(workspaceId ?? "")}/theme`,
					signal,
				),
				(s) => s.ThemeDTO,
			),
	});
}

export const fetchMe = (signal?: AbortSignal) =>
	api<MeDTO>("GET", "/auth/me", undefined, signal ? { signal } : {}).then(
		(me) => checked(me, (s) => s.MeDTO),
	);

export function useMe() {
	return useQuery({
		queryKey: queryKeys.me,
		queryFn: ({ signal }) => fetchMe(signal),
	});
}

/** The members of a workspace; also used outside React to name who did something. */
export const membersOptions = (ws: string) => ({
	queryKey: queryKeys.members(ws),
	queryFn: async ({ signal }: { signal: AbortSignal }) =>
		checked(
			await get<MemberDTO[]>(
				`/workspaces/${encodeURIComponent(ws)}/members`,
				signal,
			),
			(s) => s.MemberDTO.array(),
		),
});

export function useMembers(ws: string | undefined) {
	return useQuery({
		...membersOptions(ws ?? ""),
		enabled: Boolean(ws),
	});
}

export function useTeams(ws: string | undefined) {
	return useQuery({
		queryKey: queryKeys.teams(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<TeamDTO[]>(
					`/workspaces/${encodeURIComponent(ws ?? "")}/teams`,
					signal,
				),
				(s) => s.TeamDTO.array(),
			),
	});
}

export function useInvitations(ws: string | undefined, enabled = true) {
	return useQuery({
		queryKey: queryKeys.invitations(ws ?? ""),
		enabled: Boolean(ws) && enabled,
		queryFn: async ({ signal }) =>
			checked(
				await get<InvitationDTO[]>(
					`/workspaces/${encodeURIComponent(ws ?? "")}/invitations`,
					signal,
				),
				(s) => s.InvitationDTO.array(),
			),
	});
}

export function useInvitationPreview(token: string) {
	return useQuery({
		queryKey: queryKeys.invitation(token),
		queryFn: async ({ signal }) =>
			checked(
				await get<InvitationPreviewDTO>(
					`/invitations/by-token/${encodeURIComponent(token)}`,
					signal,
				),
				(s) => s.InvitationPreviewDTO,
			),
	});
}

// ---- mutations ----

/** Auth mutations set `meta.public` so a 401 on them is a wrong password, not an expired session. */
const PUBLIC = { public: true } as const;

/**
 * A different person must never see the previous person's cached lists: drop everything
 * except what is not about anyone (the instance) and the invitation being read right now.
 */
export function clearUserCaches(qc: QueryClient) {
	qc.removeQueries({
		predicate: (q) =>
			q.queryKey[0] !== "instance" &&
			q.queryKey[0] !== "invitation" &&
			q.queryKey[0] !== "ocicat-json",
	});
}

/** Reads the session fresh into the cache (so the next screen never flashes a skeleton). */
async function loadMe(qc: QueryClient) {
	await qc.fetchQuery({
		queryKey: queryKeys.me,
		queryFn: ({ signal }) => fetchMe(signal),
		staleTime: 0,
	});
}

export function useSetup() {
	const qc = useQueryClient();
	return useMutation({
		meta: PUBLIC,
		mutationFn: async (input: SetupInput) =>
			checked(
				await api<{ user: UserDTO; workspace: WorkspaceDTO }>(
					"POST",
					"/setup",
					input,
				),
				userAndWorkspace,
			),
		onSuccess: async () => {
			clearUserCaches(qc);
			await qc.invalidateQueries({ queryKey: queryKeys.instance });
			// Setup names the installation, which is what the entry screens show.
			await qc.invalidateQueries({ queryKey: queryKeys.ocicatJson });
			await loadMe(qc);
		},
	});
}

export function useLogin() {
	const qc = useQueryClient();
	return useMutation({
		meta: PUBLIC,
		mutationFn: async (input: LoginInput) =>
			checked(
				await api<UserDTO>("POST", "/auth/login", input),
				(s) => s.UserDTO,
			),
		onSuccess: async () => {
			clearUserCaches(qc);
			await loadMe(qc);
		},
	});
}

export function useLogout() {
	return useMutation({
		meta: PUBLIC,
		mutationFn: () => api<void>("POST", "/auth/logout"),
	});
}

export function useRequestPasswordReset() {
	return useMutation({
		meta: PUBLIC,
		mutationFn: (input: ResetRequestInput) =>
			api<void>("POST", "/auth/password-reset/request", input),
	});
}

export function useConfirmPasswordReset() {
	return useMutation({
		meta: PUBLIC,
		mutationFn: (input: ResetConfirmInput) =>
			api<void>("POST", "/auth/password-reset/confirm", input),
	});
}

export function useAcceptInvitation(token: string) {
	const qc = useQueryClient();
	return useMutation({
		meta: PUBLIC,
		mutationFn: async (input: AcceptInvitationInput) =>
			checked(
				await api<{ user: UserDTO; workspace: WorkspaceDTO }>(
					"POST",
					`/invitations/by-token/${encodeURIComponent(token)}/accept`,
					input,
				),
				userAndWorkspace,
			),
		onSuccess: async () => {
			clearUserCaches(qc);
			await loadMe(qc);
		},
	});
}

export function useUpdateProfile() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: UpdateProfileInput) =>
			checked(
				await api<MeUserDTO>("PATCH", "/auth/me", input),
				(s) => s.MeUserDTO,
			),
		onSuccess: () =>
			Promise.all([
				qc.invalidateQueries({ queryKey: queryKeys.me }),
				qc.invalidateQueries({ queryKey: ["workspaces"] }),
			]),
	});
}

export function useChangePassword() {
	return useMutation({
		mutationFn: (input: ChangePasswordInput) =>
			api<void>("POST", "/auth/password", input),
	});
}

export function useUpdateWorkspace(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: UpdateWorkspaceInput) =>
			checked(
				await api<WorkspaceDTO>(
					"PATCH",
					`/workspaces/${encodeURIComponent(ws)}`,
					input,
				),
				(s) => s.WorkspaceDTO,
			),
		// The answer is the truth: write it into `me` (no refetch, so the address in the URL and the
		// one in the session never disagree for a moment) and keep "last workspace" pointing at it.
		onSuccess: (saved) => {
			const before = qc
				.getQueryData<MeDTO>(queryKeys.me)
				?.workspaces.find((w) => w.workspace.id === saved.id)?.workspace.slug;
			qc.setQueryData<MeDTO>(queryKeys.me, (me) =>
				me
					? {
							...me,
							workspaces: me.workspaces.map((w) =>
								w.workspace.id === saved.id ? { ...w, workspace: saved } : w,
							),
						}
					: me,
			);
			if (before && readLastWorkspace() === before)
				writeLastWorkspace(saved.slug);
		},
	});
}

export function useUpdateMemberRole(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (v: { userId: string; role: Role }) =>
			checked(
				await api<MemberDTO>(
					"PATCH",
					`/workspaces/${encodeURIComponent(ws)}/members/${encodeURIComponent(v.userId)}`,
					{
						role: v.role,
					},
				),
				(s) => s.MemberDTO,
			),
		onSuccess: () =>
			Promise.all([
				qc.invalidateQueries({ queryKey: queryKeys.members(ws) }),
				qc.invalidateQueries({ queryKey: queryKeys.me }),
			]),
	});
}

export function useRemoveMember(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (userId: string) =>
			api<void>(
				"DELETE",
				`/workspaces/${encodeURIComponent(ws)}/members/${encodeURIComponent(userId)}`,
			),
		onSuccess: () =>
			Promise.all([
				qc.invalidateQueries({ queryKey: queryKeys.members(ws) }),
				qc.invalidateQueries({ queryKey: queryKeys.teams(ws) }),
				qc.invalidateQueries({ queryKey: queryKeys.me }),
			]),
	});
}

/** Leaving ends the person's access, so everything cached for that workspace goes; `/` then re-reads `me`. */
export function useLeaveWorkspace(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () =>
			api<void>("POST", `/workspaces/${encodeURIComponent(ws)}/leave`),
		onSuccess: () => {
			qc.removeQueries({ queryKey: ["workspaces", ws] });
		},
	});
}

export function useCreateMemberResetLink(ws: string) {
	return useMutation({
		mutationFn: async (userId: string) =>
			checked(
				await api<{ url: string }>(
					"POST",
					`/workspaces/${encodeURIComponent(ws)}/members/${encodeURIComponent(userId)}/password-reset`,
				),
				() => ({
					parse: (v) => {
						if (typeof (v as { url?: unknown }).url !== "string")
							fail("password-reset");
					},
				}),
			),
	});
}

/** Team changes also change `MemberDTO.teamIds`, so both lists are refreshed. */
function useInvalidateTeams(ws: string) {
	const qc = useQueryClient();
	return () =>
		Promise.all([
			qc.invalidateQueries({ queryKey: queryKeys.teams(ws) }),
			qc.invalidateQueries({ queryKey: queryKeys.members(ws) }),
			qc.invalidateQueries({ queryKey: queryKeys.invitations(ws) }),
		]);
}

export function useCreateTeam(ws: string) {
	const done = useInvalidateTeams(ws);
	return useMutation({
		mutationFn: async (name: string) =>
			checked(
				await api<TeamDTO>(
					"POST",
					`/workspaces/${encodeURIComponent(ws)}/teams`,
					{ name },
				),
				(s) => s.TeamDTO,
			),
		onSuccess: done,
	});
}

export function useRenameTeam(ws: string) {
	const done = useInvalidateTeams(ws);
	return useMutation({
		mutationFn: async (v: { id: string; name: string }) =>
			checked(
				await api<TeamDTO>("PATCH", `/teams/${encodeURIComponent(v.id)}`, {
					name: v.name,
				}),
				(s) => s.TeamDTO,
			),
		onSuccess: done,
	});
}

export function useDeleteTeam(ws: string) {
	const done = useInvalidateTeams(ws);
	return useMutation({
		mutationFn: (id: string) =>
			api<void>("DELETE", `/teams/${encodeURIComponent(id)}`),
		onSuccess: done,
	});
}

export function useSetTeamMember(ws: string) {
	const done = useInvalidateTeams(ws);
	return useMutation({
		mutationFn: (v: { teamId: string; userId: string; member: boolean }) =>
			v.member
				? api<TeamDTO>(
						"PUT",
						`/teams/${encodeURIComponent(v.teamId)}/members/${encodeURIComponent(v.userId)}`,
					).then(() => undefined)
				: api<void>(
						"DELETE",
						`/teams/${encodeURIComponent(v.teamId)}/members/${encodeURIComponent(v.userId)}`,
					),
		onSuccess: done,
	});
}

export function useCreateInvitation(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: CreateInvitationInput) =>
			checked(
				await api<{
					invitation: InvitationDTO;
					url: string | null;
					emailed: boolean;
				}>("POST", `/workspaces/${encodeURIComponent(ws)}/invitations`, input),
				(s) => ({
					parse: (value) => {
						const v = value as {
							invitation?: unknown;
							url?: unknown;
							emailed?: unknown;
						};
						s.InvitationDTO.parse(v.invitation);
						// The link comes back exactly when nobody was mailed.
						if (
							typeof v.emailed !== "boolean" ||
							(v.emailed ? v.url !== null : typeof v.url !== "string")
						) {
							fail("invitation");
						}
					},
				}),
			),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: queryKeys.invitations(ws) }),
	});
}

export function useRevokeInvitation(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) =>
			api<void>("DELETE", `/invitations/${encodeURIComponent(id)}`),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: queryKeys.invitations(ws) }),
	});
}
