import { useNavigate } from "react-router";
import { useT } from "../../i18n";
import { Avatar, Menu } from "../../ui";
import { SelectorIcon } from "../../ui/icons";
import { usePalette } from "../palette/PaletteContext";
import { keysOf } from "../palette/shortcuts";
import styles from "./Shell.module.css";
import { useShell } from "./ShellContext";
import { useAccountActions } from "./useAccountActions";

/** Profile, theme, language and sign-out: everything personal in one place. */
export function UserMenu() {
	const t = useT();
	const navigate = useNavigate();
	const { me } = useShell();
	const palette = usePalette();
	const account = useAccountActions();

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
				{
					id: "palette",
					label: t("shell.user.palette"),
					shortcut: keysOf("palette"),
					onSelect: palette.openPalette,
				},
				{
					id: "shortcuts",
					label: t("shortcut.help"),
					shortcut: keysOf("help"),
					onSelect: palette.openHelp,
				},
				{ separator: true },
				{ heading: t("shell.user.theme") },
				...(["system", "light", "dark"] as const).map((value) => ({
					id: `theme-${value}`,
					label: t(`theme.${value}`),
					checked: account.theme === value,
					onSelect: () => account.setTheme(value),
				})),
				{ separator: true },
				{ heading: t("shell.user.language") },
				...(["es", "en"] as const).map((value) => ({
					id: `locale-${value}`,
					label: t(`locale.${value}`),
					checked: account.locale === value,
					onSelect: () => account.setLanguage(value),
				})),
				{ separator: true },
				{
					id: "logout",
					label: t("shell.user.logout"),
					onSelect: () => void account.signOut(),
				},
			]}
		/>
	);
}
