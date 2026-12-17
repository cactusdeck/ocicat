import { useWorkspaceAppearance } from "../../api/appearance";
import { useOcicatJson } from "../../api/queries";
import { useT } from "../../i18n";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useShell } from "../shell/ShellContext";
import styles from "./Appearance.module.css";
import { AppearanceForm } from "./AppearanceForm";

/** Settings of one space: its logos and accent, or the installation's where it chose nothing. */
export default function WorkspaceAppearancePage() {
	const t = useT();
	const { workspace } = useShell();
	const appearance = useWorkspaceAppearance(workspace?.id);
	const instance = useOcicatJson();
	useDocumentTitle(t("appearance.title"), workspace?.name);
	if (!workspace) return null;
	if (appearance.isError || instance.isError)
		return (
			<ErrorState
				message={t("appearance.loadError")}
				onRetry={() => {
					void appearance.refetch();
					void instance.refetch();
				}}
			/>
		);
	if (!appearance.data || !instance.data)
		return (
			<div className={styles.loading} aria-busy="true">
				<Skeleton height={120} />
				<Skeleton height={32} width="60%" />
			</div>
		);
	const { theme } = instance.data;
	// Keyed by space, so switching spaces starts from that space's values.
	return (
		<AppearanceForm
			key={workspace.id}
			scope={{
				kind: "workspace",
				workspaceId: workspace.id,
				saved: appearance.data,
				inherited: {
					name: instance.data.name,
					accent: theme.accent,
					tintBackgrounds: theme.tintBackgrounds,
					logo: theme.logo,
					loadingAnimation: theme.loadingAnimation,
					priorities: theme.priorities,
				},
			}}
		/>
	);
}
