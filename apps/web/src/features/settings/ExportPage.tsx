import { useId } from "react";
import { type ExportFormat, workspaceExportUrl } from "../../api/exports";
import { useT } from "../../i18n";
import { ButtonLink } from "../../ui";
import { Notice } from "../common/Notice";
import { SectionHeader } from "../common/SectionHeader";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useShell } from "../shell/ShellContext";
import styles from "./Integrations.module.css";

/**
 * Settings → Integraciones → Exportar (workspace admins): the whole workspace as JSON
 * (`pulso-export` version 1) or CSV, downloaded with ordinary links (the session cookie goes
 * along; the server streams the file).
 */
export default function ExportPage() {
	const t = useT();
	const { workspace } = useShell();
	useDocumentTitle(t("integrations.export"), workspace?.name);
	if (!workspace) return null;
	return (
		<div className={styles.page}>
			<SectionHeader
				title={t("export.title")}
				description={t("export.description")}
			/>
			<ul className={styles.list}>
				<Download workspaceId={workspace.id} format="json" />
				<Download workspaceId={workspace.id} format="csv" />
			</ul>
			<Notice>{t("export.attachments")}</Notice>
			<p className={styles.note}>{t("export.project")}</p>
		</div>
	);
}

function Download({
	workspaceId,
	format,
}: {
	workspaceId: string;
	format: ExportFormat;
}) {
	const t = useT();
	const id = useId();
	return (
		<li className={styles.item}>
			<p id={id} className={styles.result}>
				{t(`export.${format}.help`)}
			</p>
			<div className={styles.actions}>
				<ButtonLink
					href={workspaceExportUrl(workspaceId, format)}
					download
					variant={format === "json" ? "primary" : "secondary"}
					aria-describedby={id}
				>
					{t(`export.${format}`)}
				</ButtonLink>
			</div>
		</li>
	);
}
