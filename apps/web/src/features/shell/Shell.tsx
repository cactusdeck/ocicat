import { Suspense, useEffect, useMemo, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useMatch } from "react-router";
import { useMe } from "../../api/queries";
import { useT } from "../../i18n";
import { Button, Spinner, Wordmark } from "../../ui";
import { HomeIcon, MenuIcon, SettingsIcon } from "../../ui/icons";
import { readLastWorkspace, writeLastWorkspace } from "./lastWorkspace";
import NotFound from "./NotFound";
import styles from "./Shell.module.css";
import { ShellContext, type ShellValue } from "./ShellContext";
import { UserMenu } from "./UserMenu";
import { usePreferencesFromProfile } from "./usePreferencesFromProfile";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

/** The signed-in frame: workspace switcher, navigation and the person's menu around the page. */
export default function Shell() {
	const t = useT();
	const me = useMe();
	const { pathname } = useLocation();
	const match = useMatch("/w/:ws/*");
	const [open, setOpen] = useState(false);
	const user = me.data?.user;
	usePreferencesFromProfile(user);

	const requested = match?.params.ws;
	const workspaces = me.data?.workspaces ?? [];
	const found = requested
		? workspaces.find((w) => w.workspace.slug === requested)
		: (workspaces.find((w) => w.workspace.slug === readLastWorkspace()) ??
			workspaces[0]);
	const missing = Boolean(requested) && !found;

	const slug = found?.workspace.slug;
	useEffect(() => {
		if (requested && slug) writeLastWorkspace(slug);
	}, [requested, slug]);

	// The drawer (small screens) closes when you go somewhere.
	// biome-ignore lint/correctness/useExhaustiveDependencies: closing on every navigation is the point
	useEffect(() => setOpen(false), [pathname]);
	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open]);

	const value = useMemo<ShellValue | null>(
		() =>
			me.data
				? {
						me: me.data,
						workspace: found?.workspace ?? null,
						role: found?.role ?? null,
						isAdmin: found?.role === "admin",
					}
				: null,
		[me.data, found],
	);
	if (!value) return null;

	const base = value.workspace ? `/w/${value.workspace.slug}` : null;
	const settingsHome = base
		? `${base}/settings/${value.isAdmin ? "workspace" : "members"}`
		: "/settings/profile";
	const onSettings =
		pathname.includes("/settings/") || pathname === "/settings/profile";

	return (
		<ShellContext.Provider value={value}>
			<div className={styles.shell} data-open={open || undefined}>
				<a href="#main" className={styles.skip}>
					{t("shell.skip")}
				</a>
				<header className={styles.topbar}>
					<Button
						variant="ghost"
						aria-label={t("shell.menu")}
						aria-expanded={open}
						aria-controls="sidebar"
						onClick={() => setOpen((v) => !v)}
					>
						<MenuIcon size={18} />
					</Button>
					<Wordmark size={18} />
				</header>
				<div
					className={styles.backdrop}
					aria-hidden="true"
					onClick={() => setOpen(false)}
				/>
				<aside id="sidebar" className={styles.sidebar}>
					<div className={styles.brand}>
						<Wordmark size={18} />
					</div>
					<WorkspaceSwitcher />
					<nav aria-label={t("shell.nav.label")} className={styles.nav}>
						{base ? (
							<NavLink to={base} end className={styles.link}>
								<HomeIcon />
								<span className={styles.label}>{t("shell.nav.home")}</span>
							</NavLink>
						) : null}
						<Link
							to={settingsHome}
							className={styles.link}
							aria-current={onSettings ? "page" : undefined}
						>
							<SettingsIcon />
							<span className={styles.label}>{t("shell.nav.settings")}</span>
						</Link>
					</nav>
					<div className={styles.spacer} />
					<UserMenu />
				</aside>
				<main id="main" className={styles.main} tabIndex={-1}>
					{missing ? (
						<NotFound />
					) : (
						<Suspense fallback={<MainLoading />}>
							<Outlet />
						</Suspense>
					)}
				</main>
			</div>
		</ShellContext.Provider>
	);
}

function MainLoading() {
	return (
		<div className={styles.loading}>
			<Spinner size={20} />
		</div>
	);
}
