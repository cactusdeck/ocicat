import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router";
import {
	InstanceGate,
	RequireSession,
	ScreenLoading,
} from "../features/auth/guards";
import Shell from "../features/shell/Shell";
import { useShell } from "../features/shell/ShellContext";

// Auth and settings screens load on demand: the first paint only needs the guards and the shell.
const SetupPage = lazy(() => import("../features/auth/SetupPage"));
const LoginPage = lazy(() => import("../features/auth/LoginPage"));
const ResetRequestPage = lazy(
	() => import("../features/auth/ResetRequestPage"),
);
const ResetConfirmPage = lazy(
	() => import("../features/auth/ResetConfirmPage"),
);
const AcceptInvitePage = lazy(
	() => import("../features/auth/AcceptInvitePage"),
);
const RootRedirect = lazy(() => import("../features/shell/RootRedirect"));
const ProjectsPage = lazy(() => import("../features/projects/ProjectsPage"));
const ProjectLayout = lazy(() => import("../features/projects/ProjectLayout"));
const ProjectTasksPage = lazy(
	() => import("../features/tasks/ProjectTasksPage"),
);
const NotFound = lazy(() => import("../features/shell/NotFound"));
const SettingsLayout = lazy(
	() => import("../features/settings/SettingsLayout"),
);
const WorkspacePage = lazy(() => import("../features/settings/WorkspacePage"));
const MembersPage = lazy(() => import("../features/settings/MembersPage"));
const TeamsPage = lazy(() => import("../features/settings/TeamsPage"));
const InvitationsPage = lazy(
	() => import("../features/settings/InvitationsPage"),
);
const ProfilePage = lazy(() => import("../features/settings/ProfilePage"));
const AdminOnly = lazy(() =>
	import("../features/settings/AdminOnly").then((m) => ({
		default: m.AdminOnly,
	})),
);
const NotGuest = lazy(() =>
	import("../features/settings/AdminOnly").then((m) => ({
		default: m.NotGuest,
	})),
);
// Dev-only: the condition is a build-time constant, so the gallery never reaches production.
const UiGallery = import.meta.env.DEV
	? lazy(() => import("../dev/UiGallery"))
	: null;

/**
 * Route map
 *   /setup /login /reset /reset/:token /invite/:token   public (everything first needs setupDone)
 *   /                                                   session → last or first workspace
 *   /w/:ws                                              session → projects page (the workspace home)
 *   /w/:ws/p/:key                                       session → the project's tasks (a previous key is replaced)
 *   /w/:ws/settings/{workspace,invitations}             session + workspace admin
 *   /w/:ws/settings/{members,teams}                     session, not a guest
 *   /settings/profile                                   session
 */
export function AppRoutes() {
	return (
		<Suspense fallback={<ScreenLoading />}>
			<Routes>
				{UiGallery ? <Route path="/dev/ui" element={<UiGallery />} /> : null}
				<Route element={<InstanceGate />}>
					<Route path="/setup" element={<SetupPage />} />
					<Route path="/login" element={<LoginPage />} />
					<Route path="/reset" element={<ResetRequestPage />} />
					<Route path="/reset/:token" element={<ResetConfirmPage />} />
					<Route path="/invite/:token" element={<AcceptInvitePage />} />
					<Route element={<RequireSession />}>
						<Route element={<Shell />}>
							<Route path="/" element={<RootRedirect />} />
							<Route path="/w/:ws" element={<ProjectsPage />} />
							<Route path="/w/:ws/p/:key" element={<ProjectLayout />}>
								<Route index element={<ProjectTasksPage />} />
								<Route path="*" element={<NotFound />} />
							</Route>
							<Route element={<SettingsLayout />}>
								<Route path="/w/:ws/settings" element={<SettingsIndex />} />
								<Route
									path="/w/:ws/settings/workspace"
									element={
										<AdminOnly>
											<WorkspacePage />
										</AdminOnly>
									}
								/>
								<Route
									path="/w/:ws/settings/members"
									element={
										<NotGuest>
											<MembersPage />
										</NotGuest>
									}
								/>
								<Route
									path="/w/:ws/settings/teams"
									element={
										<NotGuest>
											<TeamsPage />
										</NotGuest>
									}
								/>
								<Route
									path="/w/:ws/settings/invitations"
									element={
										<AdminOnly>
											<InvitationsPage />
										</AdminOnly>
									}
								/>
								<Route path="/settings/profile" element={<ProfilePage />} />
							</Route>
							<Route path="*" element={<NotFound />} />
						</Route>
					</Route>
				</Route>
			</Routes>
		</Suspense>
	);
}

function SettingsIndex() {
	const { isGuest } = useShell();
	return <Navigate to={isGuest ? "/settings/profile" : "members"} replace />;
}
