import type {
	SmtpSettingsDTO,
	SmtpTestResult,
	UpdateSmtpSettingsInput,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import { checked, get, queryKeys } from "./queries";

export const mailKeys = {
	settings: ["admin", "mail"] as const,
};

/** Administración → Correo: the SMTP configuration in force (never its password). */
export function useMailSettings() {
	return useQuery({
		queryKey: mailKeys.settings,
		queryFn: async ({ signal }) =>
			checked(
				await get<SmtpSettingsDTO>("/admin/mail", signal),
				(s) => s.SmtpSettingsDTO,
			),
	});
}

/** Saves or (`{ clear: true }`) removes it; `InstanceDTO.mail` follows, so the instance is read again. */
export function useUpdateMailSettings() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: UpdateSmtpSettingsInput) =>
			checked(
				await api<SmtpSettingsDTO>("PUT", "/admin/mail", input),
				(s) => s.SmtpSettingsDTO,
			),
		onSuccess: (settings) => {
			qc.setQueryData(mailKeys.settings, settings);
			void qc.invalidateQueries({ queryKey: queryKeys.instance });
		},
	});
}

/** Sends a test mail to the admin's own address; a failure is an answer (`ok: false`), not an error. */
export function useSendTestMail() {
	return useMutation({
		mutationFn: async () =>
			checked(
				await api<SmtpTestResult>("POST", "/admin/mail/test", {}),
				(s) => s.SmtpTestResult,
			),
	});
}
