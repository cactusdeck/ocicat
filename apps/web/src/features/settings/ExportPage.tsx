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
 * (`ocicat-export` version 1) or CSV, downloaded with ordinary links (the session cookie goes
 * along; the server streams the file). A link cannot show the server's refusal of a third
 * download at once, so the limits are said beside the buttons.
 */
export default function ExportPage() {
	const t = useT();
	const { workspace } = useShell();
	useDocumentTitle(t("integrations.export"), workspace?.name);
	const limitId = useId();
	if (!workspace) return null;
	return (
		<div className={styles.page}>
			<SectionHeader
				title={t("export.title")}
				description={t("export.description")}
			/>
			<ul className={styles.list}>
				<Download workspaceId={workspace.id} format="json" limitId={limitId} />
				<Download workspaceId={workspace.id} format="csv" limitId={limitId} />
			</ul>
			<p id={limitId} className={styles.note}>
				{t("export.limit")}
			</p>
			<Notice>{t("export.attachments")}</Notice>
			<p className={styles.note}>{t("export.project")}</p>
		</div>
	);
}

function Download({
	workspaceId,
	format,
	limitId,
}: {
	workspaceId: string;
	format: ExportFormat;
	/** The note on how many downloads may run at once, read with each button. */
	limitId: string;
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
					aria-describedby={`${id} ${limitId}`}
				>
					{t(`export.${format}`)}
				</ButtonLink>
			</div>
		</li>
	);
}
