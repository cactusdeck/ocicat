import type {
	AdminUserDTO,
	AdminWorkspaceDTO,
	CreateWorkspaceInput,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { api } from "./client";
import { checked, get, queryKeys } from "./queries";

export const adminKeys = {
	users: ["admin", "users"] as const,
	workspaces: ["admin", "workspaces"] as const,
	workspace: (ref: string) => ["admin", "workspace", ref] as const,
};

const userPath = (id: string) => `/admin/users/${encodeURIComponent(id)}`;

export function useInstanceUsers() {
	return useQuery({
		queryKey: adminKeys.users,
		queryFn: async ({ signal }) =>
			checked(await get<AdminUserDTO[]>("/admin/users", signal), (s) =>
				s.AdminUserDTO.array(),
			),
	});
}

export function useInstanceWorkspaces() {
	return useQuery({
		queryKey: adminKeys.workspaces,
		queryFn: async ({ signal }) =>
			checked(
				await get<AdminWorkspaceDTO[]>("/admin/workspaces", signal),
				(s) => s.AdminWorkspaceDTO.array(),
			),
	});
}

/** A workspace by address, for an instance admin who is not a member of it. */
export function useWorkspace(ref: string | undefined, enabled = true) {
	return useQuery({
		queryKey: adminKeys.workspace(ref ?? ""),
		enabled: enabled && Boolean(ref),
		queryFn: async ({ signal }) =>
			checked(
				await get<WorkspaceDTO>(
					`/workspaces/${encodeURIComponent(ref ?? "")}`,
					signal,
				),
				(s) => s.WorkspaceDTO,
			),
	});
}

/** Fire-and-forget: the screen must not wait for the refetch. */
function refresh(qc: QueryClient, ...keys: (readonly unknown[])[]) {
	for (const queryKey of keys) void qc.invalidateQueries({ queryKey });
}

export function useSetInstanceAdmin() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (v: { userId: string; isInstanceAdmin: boolean }) =>
			checked(
				await api<AdminUserDTO>("PUT", `${userPath(v.userId)}/instance-admin`, {
					isInstanceAdmin: v.isInstanceAdmin,
				}),
				(s) => s.AdminUserDTO,
			),
		onSuccess: () => refresh(qc, adminKeys.users, queryKeys.me),
	});
}

export function useSetUserDisabled() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (v: { userId: string; disabled: boolean }) =>
			api<void>(
				"POST",
				`${userPath(v.userId)}/${v.disabled ? "disable" : "enable"}`,
			),
		onSuccess: () => refresh(qc, adminKeys.users),
	});
}

/** The link comes back once and is never cached beyond the dialog that shows it. */
export function useCreateUserResetLink() {
	return useMutation({
		gcTime: 0,
		mutationFn: async (userId: string) =>
			checked(
				await api<{ url: string }>(
					"POST",
					`${userPath(userId)}/password-reset`,
				),
				() => ({
					parse: (v) => {
						if (typeof (v as { url?: unknown }).url !== "string")
							throw new Error("Unexpected password-reset response");
					},
				}),
			),
	});
}

export function useCreateWorkspace() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: CreateWorkspaceInput) =>
			checked(
				await api<WorkspaceDTO>("POST", "/workspaces", input),
				(s) => s.WorkspaceDTO,
			),
		onSuccess: () => refresh(qc, adminKeys.workspaces, queryKeys.me),
	});
}

/** The caller becomes admin of the space: the session's own list changes, so `me` is read again. */
export function useClaimWorkspace() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (ref: string) =>
			api<void>("POST", `/admin/workspaces/${encodeURIComponent(ref)}/claim`),
		onSuccess: () =>
			refresh(qc, queryKeys.me, adminKeys.workspaces, adminKeys.users),
	});
}
