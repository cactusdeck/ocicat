import { useEffect } from "react";
import { useT } from "../../i18n";

/** "<Page> · <Workspace> · Ocicat"; recomputed on render, so a language switch updates it too. */
export function useDocumentTitle(
	page: string | undefined,
	workspace?: string | undefined,
) {
	const t = useT();
	const title = [page, workspace, t("app.name")].filter(Boolean).join(" · ");
	useEffect(() => {
		document.title = title;
	}, [title]);
}
