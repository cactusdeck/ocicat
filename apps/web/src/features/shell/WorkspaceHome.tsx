import { Link } from "react-router";
import { useT } from "../../i18n";
import { EmptyState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import styles from "./Shell.module.css";
import { useShell } from "./ShellContext";

/** The workspace home. There are no projects yet, so this is just the empty state. */
export default function WorkspaceHome() {
	const t = useT();
	const { workspace, isAdmin } = useShell();
	useDocumentTitle(t("shell.nav.home"), workspace?.name);
	if (!workspace) return null;
	return (
		<div className={styles.page}>
			<h1 className={styles.pageTitle} tabIndex={-1}>
				{workspace.name}
			</h1>
			<div className={styles.emptyCard}>
				<EmptyState
					title={t("home.empty.title")}
					description={t("home.empty.description")}
					action={
						isAdmin ? (
							<Link
								className={styles.textLink}
								to={`/w/${workspace.slug}/settings/invitations`}
							>
								{t("home.empty.invite")}
							</Link>
						) : undefined
					}
				/>
			</div>
		</div>
	);
}
