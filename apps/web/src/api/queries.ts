import type { InstanceDTO, MeDTO } from "@cactusdeck/pulso-shared";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api } from "./client";

export const queryKeys = {
	instance: ["instance"] as const,
	me: ["me"] as const,
};

/** Never retry a 4xx (it will not change); retry network/5xx twice. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
	if (error instanceof ApiError && error.status >= 400 && error.status < 500)
		return false;
	return failureCount < 2;
}

export function useInstance() {
	return useQuery({
		queryKey: queryKeys.instance,
		queryFn: ({ signal }) =>
			api<InstanceDTO>("GET", "/instance", undefined, { signal }),
	});
}

export function useMe() {
	return useQuery({
		queryKey: queryKeys.me,
		queryFn: ({ signal }) =>
			api<MeDTO>("GET", "/auth/me", undefined, { signal }),
	});
}
