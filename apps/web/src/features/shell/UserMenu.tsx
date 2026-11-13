import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { useLogout, useUpdateProfile } from "../../api/queries";
import { useTheme } from "../../app/theme";
import { type Locale, useLocale, useT } from "../../i18n";
import { Avatar, Menu, useToast } from "../../ui";
import { SelectorIcon } from "../../ui/icons";
import { describeError } from "../common/validation";
import styles from "./Shell.module.css";
import { useShell } from "./ShellContext";

/** Profile, theme, language and sign-out: everything personal in one place. */
export function UserMenu() {
	const t = useT();
	const navigate = useNavigate();
	const toast = useToast();
	const { me } = useShell();
	const { pref, setPref } = useTheme();
	const { locale, setLocale } = useLocale();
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

	return (
		<Menu
			align="start"
			trigger={
				<button
					type="button"
					className={styles.switcher}
					title={me.user.name}
					aria-label={t("shell.user.menu", { name: me.user.name })}
				>
					<Avatar
						name={me.user.name}
						size="md"
						src={me.user.avatarUrl}
						decorative
					/>
					<span className={styles.label}>{me.user.name}</span>
					<span className={styles.chevron}>
						<SelectorIcon />
					</span>
				</button>
			}
			items={[
				{
					id: "profile",
					label: t("shell.user.profile"),
					onSelect: () => navigate("/settings/profile"),
				},
				{ separator: true },
				{ heading: t("shell.user.theme") },
				...(["system", "light", "dark"] as const).map((value) => ({
					id: `theme-${value}`,
					label: t(`theme.${value}`),
					checked: pref === value,
					onSelect: () => {
						setPref(value);
						save({ theme: value });
					},
				})),
				{ separator: true },
				{ heading: t("shell.user.language") },
				...(["es", "en"] as const).map((value) => ({
					id: `locale-${value}`,
					label: t(`locale.${value}`),
					checked: locale === value,
					onSelect: () => {
						setLocale(value)
							.then(() => save({ locale: value }))
							.catch(() =>
								toast.show({ title: t("errors.generic"), tone: "error" }),
							);
					},
				})),
				{ separator: true },
				{
					id: "logout",
					label: t("shell.user.logout"),
					onSelect: async () => {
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
				},
			]}
		/>
	);
}
