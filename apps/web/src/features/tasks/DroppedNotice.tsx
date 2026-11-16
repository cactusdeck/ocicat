import type { TemplateDropped } from "@cactusdeck/pulso-shared";
import { useCustomFields } from "../../api/customFields";
import { useLabels } from "../../api/labels";
import { useProjectPeople } from "../../api/projects";
import { type MessageKey, useT } from "../../i18n";
import { Notice } from "../common/Notice";
import { useShell } from "../shell/ShellContext";

/**
 * What reading a template removed (a label that was deleted, a person who lost access, a field or
 * an option that is gone), in plain words. Names are looked up where something of that name still
 * exists; the rest are "…que ya no existe". Draws nothing when nothing was removed.
 */
export function DroppedNotice({
	projectId,
	dropped,
}: {
	projectId: string;
	dropped: readonly TemplateDropped[];
}) {
	const t = useT();
	const { workspace } = useShell();
	const labels = useLabels(workspace?.id).data;
	const people = useProjectPeople(projectId).data;
	const fields = useCustomFields(projectId).data;
	if (dropped.length === 0) return null;
	const nameOf = (item: TemplateDropped): string | undefined => {
		switch (item.kind) {
			case "label":
				return labels?.find((l) => l.id === item.id)?.name;
			case "person":
				return people?.find((p) => p.id === item.id)?.name;
			case "field":
				return fields?.find((f) => f.id === item.id)?.name;
			case "option":
				return fields?.flatMap((f) => f.options).find((o) => o.id === item.id)
					?.name;
		}
	};
	const items = dropped.map((item) => {
		const name = nameOf(item);
		return name === undefined
			? t(`templates.dropped.${item.kind}Gone` satisfies MessageKey)
			: t(`templates.dropped.${item.kind}` satisfies MessageKey, { name });
	});
	return <Notice>{t("templates.dropped", { items: items.join(", ") })}</Notice>;
}
