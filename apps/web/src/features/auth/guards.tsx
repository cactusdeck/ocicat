import { Navigate, Outlet, useLocation } from "react-router";
import { ApiError } from "../../api/client";
import { useInstance, useMe } from "../../api/queries";
import { useT } from "../../i18n";
import { Button, LoadingArea, useDelayedLoader } from "../../ui";
import styles from "./guards.module.css";
import { loginUrl } from "./next";

/**
 * The whole screen while it loads: the loading mark in the middle. `visible` comes from a caller
 * that owns the loading flag (`useDelayedLoader`); without it the mark waits the usual delay.
 */
export function ScreenLoading({ visible }: { visible?: boolean } = {}) {
	return <LoadingArea visible={visible} className={styles.center} />;
}

export function ScreenError({ onRetry }: { onRetry(): void }) {
	const t = useT();
	return (
		<div className={styles.center} role="alert">
			<p>{t("errors.network")}</p>
			<Button onClick={onRetry}>{t("common.retry")}</Button>
		</div>
	);
}

/** Until setup is done every route leads to /setup. (The setup screen itself decides what to do once it is.) */
export function InstanceGate() {
	const instance = useInstance();
	const { pathname } = useLocation();
	const loader = useDelayedLoader(instance.isPending);
	if (loader.blocking || instance.isPending)
		return <ScreenLoading visible={loader.visible} />;
	if (instance.isError)
		return <ScreenError onRetry={() => instance.refetch()} />;
	if (!instance.data.setupDone && pathname !== "/setup") {
		return <Navigate to="/setup" replace />;
	}
	return <Outlet />;
}

/** Everything behind the session: no session (or an ended one) goes to /login?next=<here>. */
export function RequireSession() {
	const me = useMe();
	const { pathname, search } = useLocation();
	const loader = useDelayedLoader(me.isPending);
	if (me.error instanceof ApiError && me.error.status === 401) {
		return <Navigate to={loginUrl(pathname + search)} replace />;
	}
	if (loader.blocking) return <ScreenLoading visible={loader.visible} />;
	if (me.isError) return <ScreenError onRetry={() => me.refetch()} />;
	return <Outlet />;
}
