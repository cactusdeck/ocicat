import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { useLogout, useUpdateProfile } from "../../api/queries";
import { useTheme } from "../../app/theme";
import { type Locale, useLocale, useT } from "../../i18n";
import { useToast } from "../../ui";
import { describeError } from "../common/validation";

/** Theme, language and sign-out: what the person's menu and the command palette both do. */
export function useAccountActions() {
	const t = useT();
	const navigate = useNavigate();
	const toast = useToast();
	const { pref, setPref } = useTheme();
	const { locale, pending, setLocale } = useLocale();
	const update = useUpdateProfile();
	const logout = useLogout();
	const queryClient = useQueryClient();

	const save = (input: {
		locale?: Locale;
		theme?: "system" | "light" | "dark";
	}) =>
		update
			.mutateAsync(input)
			.catch(() => toast.show({ title: t("errors.generic"), tone: "error" }));

	return {
		theme: pref,
		// The language asked for shows at once, while it loads.
		locale: pending ?? locale,
		setTheme(value: "system" | "light" | "dark") {
			setPref(value);
			void save({ theme: value });
		},
		setLanguage(value: Locale) {
			setLocale(value)
				.then(() => save({ locale: value }))
				.catch(() => toast.show({ title: t("errors.generic"), tone: "error" }));
		},
		async signOut() {
			try {
				await logout.mutateAsync();
			} catch (error) {
				// Still signed in: say so, and leave everything as it was.
				toast.show({
					title: describeError(error).form ?? t("errors.generic"),
					tone: "error",
				});
				return;
			}
			navigate("/login", { replace: true });
			// After the route changed, so nothing that is still mounted refetches.
			setTimeout(() => queryClient.clear(), 0);
		},
	};
}
