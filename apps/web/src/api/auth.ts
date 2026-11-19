import type {
	EmailVerificationRequestDTO,
	UnsubscribeResultDTO,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import { checked, queryKeys } from "./queries";

/** The links people follow from a mail need no session: a 401 there is not a session that ended. */
const PUBLIC = { public: true } as const;

/**
 * "Enviar enlace de verificación". `sent: false` is an answer, not an error: already verified,
 * no mail in the installation, or the mail failed; the caller tells which from `me` and `instance`.
 */
export function useRequestEmailVerification() {
	return useMutation({
		mutationFn: async () =>
			checked(
				await api<EmailVerificationRequestDTO>(
					"POST",
					"/auth/me/verify-email",
					{},
				),
				(s) => s.EmailVerificationRequestDTO,
			),
	});
}

/** Follows a `/verify-email/:token` link; the account in this tab, if any, is read again. */
export function useConfirmEmailVerification() {
	const qc = useQueryClient();
	return useMutation({
		meta: PUBLIC,
		mutationFn: (token: string) =>
			api<{ ok: true }>("POST", "/auth/verify-email", { token }),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.me }),
	});
}

/** "Dejar de recibir estos correos": turns off what that mail was about and says what it was. */
export function useUnsubscribe() {
	const qc = useQueryClient();
	return useMutation({
		meta: PUBLIC,
		mutationFn: async (token: string) =>
			checked(
				await api<UnsubscribeResultDTO>(
					"POST",
					`/unsubscribe/${encodeURIComponent(token)}`,
					{},
				),
				(s) => s.UnsubscribeResultDTO,
			),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.me }),
	});
}
