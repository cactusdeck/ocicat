import { projectExportUrl } from "../../api/exports";
import { useT } from "../../i18n";
import { Button, Menu } from "../../ui";

/** "Exportar" in a project's header: the project as JSON or CSV, for anyone who reads it (links, with the session cookie). */
export function ProjectExportMenu({ projectId }: { projectId: string }) {
	const t = useT();
	return (
		<Menu
			align="end"
			trigger={
				<Button size="sm" variant="ghost">
					{t("project.export")}
				</Button>
			}
			items={[
				{
					id: "json",
					label: t("export.json"),
					href: projectExportUrl(projectId, "json"),
					download: true,
				},
				{
					id: "csv",
					label: t("export.csv"),
					href: projectExportUrl(projectId, "csv"),
					download: true,
				},
				// The server refuses a third download at once; a link cannot say so.
				{ separator: true },
				{ heading: t("export.limit.short") },
			]}
		/>
	);
}
