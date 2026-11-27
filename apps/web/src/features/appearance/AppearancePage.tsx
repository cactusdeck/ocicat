import { useInstanceAppearance } from "../../api/appearance";
import { useT } from "../../i18n";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import styles from "./Appearance.module.css";
import { AppearanceForm } from "./AppearanceForm";

/** Settings of the installation: name, logos, accent, the sign-in image, priorities and the first day of the week. */
export default function AppearancePage() {
	const t = useT();
	const appearance = useInstanceAppearance();
	useDocumentTitle(t("appearance.title"), t("admin.title"));
	if (appearance.isError)
		return (
			<ErrorState
				message={t("appearance.loadError")}
				onRetry={() => appearance.refetch()}
			/>
		);
	if (!appearance.data)
		return (
			<div className={styles.loading} aria-busy="true">
				<Skeleton height={120} />
				<Skeleton height={32} width="60%" />
			</div>
		);
	return (
		<AppearanceForm
			scope={{ kind: "instance", saved: appearance.data.appearance }}
		/>
	);
}
