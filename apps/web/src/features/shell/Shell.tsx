import {
	type MouseEvent,
	Suspense,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	Link,
	NavLink,
	Outlet,
	useLocation,
	useMatch,
	useNavigate,
} from "react-router";
import { useWorkspace } from "../../api/admin";
import { useMe } from "../../api/queries";
import { usePaintWorkspaceTheme } from "../../app/workspaceTheme";
import { useExtensionStarter } from "../../extensions/registry";
import { useT } from "../../i18n";
import { ConnectionNotice } from "../../realtime/ConnectionNotice";
import { RealtimeProvider } from "../../realtime/RealtimeProvider";
import { readLastLayout, workspacePage } from "../../storage/lastLayout";
import {
	readLastWorkspace,
	writeLastWorkspace,
} from "../../storage/lastWorkspace";
import { BrandMark, Button, LoadingArea, useDelayedLoader } from "../../ui";
import {
	BoxIcon,
	ChartIcon,
	CheckCircleIcon,
	FlagIcon,
	HomeIcon,
	MenuIcon,
	SettingsIcon,
	UsersIcon,
} from "../../ui/icons";
import { LiveFocusKeeper } from "../common/LiveFocusKeeper";
import { InboxBell } from "../inbox/InboxBell";
import { PaletteHost } from "../palette/PaletteHost";
import { ProjectNav } from "../projects/ProjectNav";
import { AsAdminBanner } from "./AsAdminBanner";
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
	const { pathname, search } = useLocation();
	const match = useMatch("/w/:ws/*");
	const [open, setOpen] = useState(false);
	const user = me.data?.user;
	usePreferencesFromProfile(user);
	useExtensionStarter();

	const requested = match?.params.ws;
	const workspaces = me.data?.workspaces ?? [];
	const byAddress = requested
		? workspaces.find((w) => w.workspace.slug === requested)
		: (workspaces.find((w) => w.workspace.slug === readLastWorkspace()) ??
			workspaces[0]);

	// If the workspace we were looking at is still there under another address, it was renamed
	// (here or elsewhere): keep showing it while the address in the URL catches up. Only an
	// address that WAS this workspace's counts: a mistyped one is not-found, not "the last one".
	const lastSeen = useRef<{ id: string; slug: string } | null>(null);
	const seenBefore = lastSeen.current;
	if (byAddress)
		lastSeen.current = {
			id: byAddress.workspace.id,
			slug: byAddress.workspace.slug,
		};
	const renamed =
		requested && !byAddress && seenBefore?.slug === requested
			? workspaces.find((w) => w.workspace.id === seenBefore.id)
			: undefined;
	const found = byAddress ?? renamed;
	// An installation admin may look at a space they are not a member of.
	const outsider =
		Boolean(requested) && !found && user?.isInstanceAdmin === true;
	const outsiderView = useWorkspace(requested, outsider);
	const asInstanceAdmin = outsider && outsiderView.data !== undefined;
	const checkingOutsider = outsider && outsiderView.isPending;
	// Held until the mark has formed once it shows (and nothing while the check is quick).
	const outsiderLoader = useDelayedLoader(checkingOutsider);
	const missing =
		Boolean(requested) && !found && !asInstanceAdmin && !checkingOutsider;
	const navigate = useNavigate();
	const renamedTo = renamed?.workspace.slug;
	useEffect(() => {
		if (renamedTo && requested) {
			navigate(
				{
					pathname: pathname.replace(`/w/${requested}`, `/w/${renamedTo}`),
					search,
				},
				{ replace: true },
			);
		}
	}, [renamedTo, requested, pathname, search, navigate]);

	const slug = found?.workspace.slug;
	useEffect(() => {
		if (requested && slug) writeLastWorkspace(slug);
	}, [requested, slug]);

	// The drawer (small screens) closes when you go somewhere.
	// biome-ignore lint/correctness/useExhaustiveDependencies: closing on every navigation is the point
	useEffect(() => setOpen(false), [pathname]);
	const menuButton = useRef<HTMLButtonElement>(null);
	const sidebar = useRef<HTMLElement>(null);
	/** Closing by choice (Escape, backdrop, the button) hands focus back to the button that opened it. */
	const closeDrawer = () => {
		setOpen(false);
		menuButton.current?.focus();
	};
	// Opening moves focus into the drawer, so keyboard users land on it, not behind it.
	useEffect(() => {
		if (open) {
			sidebar.current?.querySelector<HTMLElement>("button, a[href]")?.focus();
		}
	}, [open]);
	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				setOpen(false);
				menuButton.current?.focus();
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open]);

	usePaintWorkspaceTheme(
		found?.workspace.id ??
			(asInstanceAdmin ? outsiderView.data?.id : undefined),
	);

	const value = useMemo<ShellValue | null>(
		() =>
			me.data
				? {
						me: me.data,
						workspace:
							found?.workspace ??
							(asInstanceAdmin ? (outsiderView.data ?? null) : null),
						role: found?.role ?? null,
						isAdmin: found?.role === "admin" || asInstanceAdmin,
						isGuest: found?.role === "guest",
						canCreateProjects:
							asInstanceAdmin ||
							(found !== undefined && found.role !== "guest"),
						asInstanceAdmin,
					}
				: null,
		[me.data, found, asInstanceAdmin, outsiderView.data],
	);
	if (!value) return null;
	const base = value.workspace ? `/w/${value.workspace.slug}` : null;
	const workspaceId = value.workspace?.id;
	/**
	 * "Mis tareas" and "Todas las tareas" open on the layout (list or board) last used on each page:
	 * the link is the page's (so it reads as current on both), and a plain click goes to the board
	 * when that was the last one.
	 */
	const toRemembered =
		(kind: "mine" | "all", path: string) => (event: MouseEvent) => {
			if (
				!workspaceId ||
				event.button !== 0 ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey ||
				event.altKey ||
				readLastLayout(workspacePage(workspaceId, kind)) !== "board"
			)
				return;
			event.preventDefault();
			navigate(`${path}/board`);
		};
	const settingsHome =
		base && !value.isGuest
			? `${base}/settings/${value.isAdmin ? "workspace" : "members"}`
			: "/settings/profile";
	const onSettings =
		pathname.includes("/settings/") || pathname === "/settings/profile";
	// Every tab of Administration (Pro adds its own) keeps the item marked, not only the first one.
	const onAdmin = pathname === "/admin" || pathname.startsWith("/admin/");

	return (
		<ShellContext.Provider value={value}>
			<RealtimeProvider workspaceId={value.workspace?.id}>
				<PaletteHost>
					<div className={styles.shell} data-open={open || undefined}>
						<a href="#main" className={styles.skip}>
							{t("shell.skip")}
						</a>
						<header className={styles.topbar}>
							<Button
								ref={menuButton}
								variant="ghost"
								aria-label={t("shell.menu")}
								aria-expanded={open}
								aria-controls="sidebar"
								onClick={() => (open ? closeDrawer() : setOpen(true))}
							>
								<MenuIcon size={18} />
							</Button>
							<BrandMark size={18} workspaceId={value.workspace?.id} />
						</header>
						<div
							className={styles.backdrop}
							aria-hidden="true"
							onClick={closeDrawer}
						/>
						<aside id="sidebar" ref={sidebar} className={styles.sidebar}>
							<div className={styles.brand}>
								<BrandMark size={18} workspaceId={value.workspace?.id} />
							</div>
							<WorkspaceSwitcher />
							<nav aria-label={t("shell.nav.label")} className={styles.nav}>
								{base ? (
									<NavLink
										to={base}
										end
										className={styles.link}
										title={t("shell.nav.home")}
									>
										<HomeIcon />
										<span className={styles.label}>{t("shell.nav.home")}</span>
									</NavLink>
								) : null}
								{base ? (
									<>
										{value.workspace && !value.asInstanceAdmin ? (
											<InboxBell workspaceId={value.workspace.id} base={base} />
										) : null}
										<NavLink
											to={`${base}/my`}
											onClick={toRemembered("mine", `${base}/my`)}
											className={styles.link}
											title={t("shell.nav.myTasks")}
										>
											<CheckCircleIcon />
											<span className={styles.label}>
												{t("shell.nav.myTasks")}
											</span>
										</NavLink>
										<NavLink
											to={`${base}/tasks`}
											onClick={toRemembered("all", `${base}/tasks`)}
											className={styles.link}
											title={t("shell.nav.allTasks")}
										>
											<BoxIcon />
											<span className={styles.label}>
												{t("shell.nav.allTasks")}
											</span>
										</NavLink>
										<NavLink
											to={`${base}/roadmap`}
											className={styles.link}
											title={t("shell.nav.roadmap")}
										>
											<ChartIcon />
											<span className={styles.label}>
												{t("shell.nav.roadmap")}
											</span>
										</NavLink>
										{value.isGuest ? null : (
											<NavLink
												to={`${base}/milestones`}
												className={styles.link}
												title={t("shell.nav.milestones")}
											>
												<FlagIcon />
												<span className={styles.label}>
													{t("shell.nav.milestones")}
												</span>
											</NavLink>
										)}
									</>
								) : null}
								<Link
									to={settingsHome}
									className={styles.link}
									title={t("shell.nav.settings")}
									aria-current={onSettings ? "page" : undefined}
								>
									<SettingsIcon />
									<span className={styles.label}>
										{t("shell.nav.settings")}
									</span>
								</Link>
								{value.me.user.isInstanceAdmin ? (
									<Link
										to="/admin/people"
										className={styles.link}
										title={t("shell.nav.admin")}
										aria-current={onAdmin ? "page" : undefined}
									>
										<UsersIcon />
										<span className={styles.label}>{t("shell.nav.admin")}</span>
									</Link>
								) : null}
							</nav>
							<ProjectNav />
							<div className={styles.spacer} />
							<UserMenu />
						</aside>
						<main id="main" className={styles.main} tabIndex={-1}>
							<ConnectionNotice />
							<LiveFocusKeeper />
							{outsiderLoader.blocking ? (
								<MainLoading
									visible={outsiderLoader.visible}
									workspaceId={workspaceId}
								/>
							) : missing ? (
								<NotFound />
							) : (
								<>
									{asInstanceAdmin && value.workspace ? (
										<AsAdminBanner slug={value.workspace.slug} />
									) : null}
									<Suspense
										fallback={<MainLoading workspaceId={workspaceId} />}
									>
										<Outlet />
									</Suspense>
								</>
							)}
						</main>
					</div>
				</PaletteHost>
			</RealtimeProvider>
		</ShellContext.Provider>
	);
}

/**
 * The main area while a screen loads. A Suspense fallback leaves `visible` out: it only waits the
 * delay (it is gone as soon as its chunk arrives, so it cannot be held).
 */
function MainLoading({
	visible,
	workspaceId,
}: {
	visible?: boolean;
	workspaceId: string | undefined;
}) {
	return (
		<LoadingArea
			visible={visible}
			workspaceId={workspaceId}
			className={styles.loading}
		/>
	);
}
