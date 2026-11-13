import type { ProjectBriefDTO } from "@cactusdeck/pulso-shared";
import { colorVars } from "../../ui";
import { PROJECT_ICON_COMPONENTS } from "../../ui/icons";
import styles from "./Projects.module.css";

/** A project's icon on its color tint, then its name (and key). The name is the accessible label. */
export function ProjectBadge({
	project,
	showKey = false,
	compact = false,
}: {
	project: ProjectBriefDTO;
	showKey?: boolean;
	/** Only the icon is drawn; the name stays for screen readers. */
	compact?: boolean;
}) {
	const Glyph = PROJECT_ICON_COMPONENTS[project.icon];
	return (
		<span className={styles.badge}>
			<span className={styles.tile} style={colorVars(project.color)}>
				<Glyph size={14} />
			</span>
			<span className={styles.badgeName} data-compact={compact || undefined}>
				{project.name}
			</span>
			{showKey ? <span className={styles.badgeKey}>{project.key}</span> : null}
		</span>
	);
}
