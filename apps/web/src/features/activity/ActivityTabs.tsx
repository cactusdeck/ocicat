import { type ComponentProps, useState } from "react";
import { useT } from "../../i18n";
import { Tabs } from "../../ui";
import { ActivitySection } from "./ActivitySection";

type Tab = "comment" | "all";

/**
 * The bottom of a task: «Comentarios» (comments only, with the box to write one) and «Actividad»
 * (comments and history together). A tab once shown stays mounted while hidden, so a comment being
 * typed survives a look at the history, and coming back does not load it again.
 */
export function ActivityTabs(
	props: Omit<ComponentProps<typeof ActivitySection>, "filter">,
) {
	const t = useT();
	const [tab, setTab] = useState<Tab>("comment");
	const [shown, setShown] = useState<ReadonlySet<Tab>>(
		() => new Set(["comment"]),
	);

	function choose(id: string) {
		const next: Tab = id === "all" ? "all" : "comment";
		setTab(next);
		setShown((old) => (old.has(next) ? old : new Set([...old, next])));
	}

	return (
		<Tabs
			variant="line"
			aria-label={t("activity.tabs.label")}
			tabs={[
				{ id: "comment", label: t("activity.tabs.comments") },
				{ id: "all", label: t("activity.tabs.all") },
			]}
			value={tab}
			onValueChange={choose}
		>
			{(["comment", "all"] as const).map((filter) =>
				shown.has(filter) ? (
					<div key={filter} hidden={filter !== tab}>
						<ActivitySection {...props} filter={filter} />
					</div>
				) : null,
			)}
		</Tabs>
	);
}
