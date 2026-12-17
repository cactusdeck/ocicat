import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { Navigate } from "react-router";
import { fetchMe, queryKeys } from "../../api/queries";
import { useT } from "../../i18n";
import { readLastWorkspace } from "../../storage/lastWorkspace";
import { LoadingArea, useDelayedLoader } from "../../ui";
import { EmptyState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import styles from "./Shell.module.css";

/** `/`: the workspace you were in last, else the first one. */
export default function RootRedirect() {
	const t = useT();
	// Always re-read the session here: arriving from "I just left a workspace" must not trust the cache.
	const me = useQuery({
		queryKey: queryKeys.me,
		queryFn: ({ signal }) => fetchMe(signal),
		staleTime: 0,
		refetchOnMount: "always",
	});
	useDocumentTitle(t("shell.noWorkspace.title"));
	// The loading mark is for arriving here (the fresh read above), not for every later refetch.
	const arriving = useRef(true);
	if (!me.isFetching) arriving.current = false;
	const loader = useDelayedLoader(me.isFetching && arriving.current);
	if (loader.blocking) {
		return <LoadingArea visible={loader.visible} className={styles.loading} />;
	}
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
