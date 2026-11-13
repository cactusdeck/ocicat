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
	ResetConfirmInput,
	ResetRequestInput,
	Role,
	SetupInput,
	TeamDTO,
	UpdateProfileInput,
	UpdateWorkspaceInput,
	UserDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { ApiError, api } from "./client";

export const queryKeys = {
	instance: ["instance"] as const,
	me: ["me"] as const,
	members: (ws: string) => ["workspaces", ws, "members"] as const,
	teams: (ws: string) => ["workspaces", ws, "teams"] as const,
	invitations: (ws: string) => ["workspaces", ws, "invitations"] as const,
	invitation: (token: string) => ["invitation", token] as const,
};

/** Never retry a 4xx (it will not change); retry network/5xx twice. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
	if (error instanceof ApiError && error.status >= 400 && error.status < 500)
		return false;
	return failureCount < 2;
}

type Shared = typeof import("@cactusdeck/pulso-shared");
type Schema = { parse(value: unknown): unknown };

/**
 * Responses are checked against the shared DTO schemas in development and tests only:
 * the branch is a build-time constant, so production ships neither the check nor zod for it.
 */
async function checked<T>(
	data: T,
	pick: (shared: Shared) => Schema,
): Promise<T> {
	if (import.meta.env.DEV) {
		pick(await import("@cactusdeck/pulso-shared")).parse(data);
	}
	return data;
}

const get = <T>(path: string, signal: AbortSignal) =>
	api<T>("GET", path, undefined, { signal });

// ---- queries ----

export function useInstance() {
	return useQuery({
		queryKey: queryKeys.instance,
		queryFn: async ({ signal }) =>
			checked(
				await get<InstanceDTO>("/instance", signal),
				(s) => s.InstanceDTO,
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

export function useMembers(ws: string | undefined) {
	return useQuery({
		queryKey: queryKeys.members(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<MemberDTO[]>(`/workspaces/${ws}/members`, signal),
				(s) => s.MemberDTO.array(),
			),
	});
}

export function useTeams(ws: string | undefined) {
	return useQuery({
		queryKey: queryKeys.teams(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(await get<TeamDTO[]>(`/workspaces/${ws}/teams`, signal), (s) =>
				s.TeamDTO.array(),
			),
	});
}

export function useInvitations(ws: string | undefined, enabled = true) {
	return useQuery({
		queryKey: queryKeys.invitations(ws ?? ""),
		enabled: Boolean(ws) && enabled,
		queryFn: async ({ signal }) =>
			checked(
				await get<InvitationDTO[]>(`/workspaces/${ws}/invitations`, signal),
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
		mutationFn: (input: SetupInput) =>
			api<{ user: UserDTO; workspace: WorkspaceDTO }>("POST", "/setup", input),
		onSuccess: async () => {
			await qc.invalidateQueries({ queryKey: queryKeys.instance });
			await loadMe(qc);
		},
	});
}

export function useLogin() {
	const qc = useQueryClient();
	return useMutation({
		meta: PUBLIC,
		mutationFn: (input: LoginInput) =>
			api<UserDTO>("POST", "/auth/login", input),
		onSuccess: () => loadMe(qc),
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
		mutationFn: (input: AcceptInvitationInput) =>
			api<{ user: UserDTO; workspace: WorkspaceDTO }>(
				"POST",
				`/invitations/by-token/${encodeURIComponent(token)}/accept`,
				input,
			),
		onSuccess: () => loadMe(qc),
	});
}

export function useUpdateProfile() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (input: UpdateProfileInput) =>
			api<UserDTO>("PATCH", "/auth/me", input),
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
		mutationFn: (input: UpdateWorkspaceInput) =>
			api<WorkspaceDTO>("PATCH", `/workspaces/${ws}`, input),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.me }),
	});
}

export function useUpdateMemberRole(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (v: { userId: string; role: Role }) =>
			api<MemberDTO>("PATCH", `/workspaces/${ws}/members/${v.userId}`, {
				role: v.role,
			}),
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
			api<void>("DELETE", `/workspaces/${ws}/members/${userId}`),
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
		mutationFn: () => api<void>("POST", `/workspaces/${ws}/leave`),
		onSuccess: () => {
			qc.removeQueries({ queryKey: ["workspaces", ws] });
		},
	});
}

export function useCreateMemberResetLink(ws: string) {
	return useMutation({
		mutationFn: (userId: string) =>
			api<{ url: string }>(
				"POST",
				`/workspaces/${ws}/members/${userId}/password-reset`,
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
		mutationFn: (name: string) =>
			api<TeamDTO>("POST", `/workspaces/${ws}/teams`, { name }),
		onSuccess: done,
	});
}

export function useRenameTeam(ws: string) {
	const done = useInvalidateTeams(ws);
	return useMutation({
		mutationFn: (v: { id: string; name: string }) =>
			api<TeamDTO>("PATCH", `/teams/${v.id}`, { name: v.name }),
		onSuccess: done,
	});
}

export function useDeleteTeam(ws: string) {
	const done = useInvalidateTeams(ws);
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", `/teams/${id}`),
		onSuccess: done,
	});
}

export function useSetTeamMember(ws: string) {
	const done = useInvalidateTeams(ws);
	return useMutation({
		mutationFn: (v: { teamId: string; userId: string; member: boolean }) =>
			v.member
				? api<TeamDTO>("PUT", `/teams/${v.teamId}/members/${v.userId}`).then(
						() => undefined,
					)
				: api<void>("DELETE", `/teams/${v.teamId}/members/${v.userId}`),
		onSuccess: done,
	});
}

export function useCreateInvitation(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (input: CreateInvitationInput) =>
			api<{ invitation: InvitationDTO; url: string; emailed: boolean }>(
				"POST",
				`/workspaces/${ws}/invitations`,
				input,
			),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: queryKeys.invitations(ws) }),
	});
}

export function useRevokeInvitation(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", `/invitations/${id}`),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: queryKeys.invitations(ws) }),
	});
}
