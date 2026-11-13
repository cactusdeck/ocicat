import { useNavigate } from "react-router";
import { useT } from "../../i18n";
import { Avatar, Menu } from "../../ui";
import { SelectorIcon } from "../../ui/icons";
import styles from "./Shell.module.css";
import { useShell } from "./ShellContext";

export function WorkspaceSwitcher() {
	const t = useT();
	const navigate = useNavigate();
	const { me, workspace } = useShell();
	// Someone who belongs to nothing has nothing to switch between.
	if (!workspace && me.workspaces.length === 0) return null;
	const name = workspace?.name ?? t("shell.workspace.none");
	return (
		<Menu
			align="start"
			trigger={
				<button
					type="button"
					className={styles.switcher}
					title={name}
					aria-label={t("shell.workspace.switch", { name })}
				>
					<Avatar name={name} size="md" decorative />
					<span className={styles.label}>{name}</span>
					<span className={styles.chevron}>
						<SelectorIcon />
					</span>
				</button>
			}
			items={[
				{ heading: t("shell.workspace.heading") },
				...me.workspaces.map(({ workspace: w }) => ({
					id: w.id,
					label: w.name,
					checked: w.id === workspace?.id,
					onSelect: () => navigate(`/w/${w.slug}`),
				})),
			]}
		/>
	);
}
