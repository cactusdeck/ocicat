import { Navigate } from "react-router";
import { useMe } from "../../api/queries";
import { useT } from "../../i18n";
import { EmptyState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { readLastWorkspace } from "./lastWorkspace";
import styles from "./Shell.module.css";

/** `/`: the workspace you were in last, else the first one. */
export default function RootRedirect() {
	const t = useT();
	const me = useMe();
	useDocumentTitle(t("shell.noWorkspace.title"));
	const workspaces = me.data?.workspaces ?? [];
	const last = readLastWorkspace();
	const target =
		workspaces.find((w) => w.workspace.slug === last) ?? workspaces[0];
	if (target) return <Navigate to={`/w/${target.workspace.slug}`} replace />;
	return (
		<div className={styles.page}>
			<h1 className={styles.srOnly}>{t("shell.noWorkspace.title")}</h1>
			<EmptyState
				title={t("shell.noWorkspace.title")}
				description={t("shell.noWorkspace.description")}
			/>
		</div>
	);
}
