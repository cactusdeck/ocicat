import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router";
import {
	InstanceGate,
	RequireSession,
	ScreenLoading,
} from "../features/auth/guards";
// Not lazy: the shell already imports it, so a dynamic import would not split it out.
import NotFound from "../features/shell/NotFound";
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
const VerifyEmailPage = lazy(() => import("../features/auth/VerifyEmailPage"));
const UnsubscribePage = lazy(() => import("../features/auth/UnsubscribePage"));
const RootRedirect = lazy(() => import("../features/shell/RootRedirect"));
const ProjectsPage = lazy(() => import("../features/projects/ProjectsPage"));
const ProjectLayout = lazy(() => import("../features/projects/ProjectLayout"));
const ProjectIndexRedirect = lazy(
	() => import("../features/projects/ProjectIndexRedirect"),
);
const InboxPage = lazy(() => import("../features/inbox/InboxPage"));
const MyTasksPage = lazy(() => import("../features/workspace/MyTasksPage"));
const AllTasksPage = lazy(() => import("../features/workspace/AllTasksPage"));
const BoardPage = lazy(() => import("../features/board/BoardPage"));
const ProjectTasksPage = lazy(
	() => import("../features/tasks/ProjectTasksPage"),
);
const TaskDetailPage = lazy(() => import("../features/tasks/TaskDetailPage"));
const ProjectSettingsLayout = lazy(
	() => import("../features/projects/settings/ProjectSettingsLayout"),
);
const GeneralPage = lazy(
	() => import("../features/projects/settings/GeneralPage"),
);
const StatusesPage = lazy(
	() => import("../features/projects/settings/StatusesPage"),
);
const FieldsPage = lazy(
	() => import("../features/projects/settings/FieldsPage"),
);
const TemplatesPage = lazy(
	() => import("../features/projects/settings/TemplatesPage"),
);
const BacklogPage = lazy(() => import("../features/backlog/BacklogPage"));
const RoadmapPage = lazy(() => import("../features/roadmap/RoadmapPage"));
const TimelinePage = lazy(() => import("../features/timeline/TimelinePage"));
const CalendarPage = lazy(() => import("../features/calendar/CalendarPage"));
const MilestonesPage = lazy(
	() => import("../features/milestones/MilestonesPage"),
);
const CyclesPage = lazy(() => import("../features/cycles/CyclesPage"));
const CycleDetailPage = lazy(
	() => import("../features/cycles/CycleDetailPage"),
);
const CycleSettingsPage = lazy(
	() => import("../features/cycles/CycleSettingsPage"),
);
const AgentInstructions = lazy(
	() => import("../features/projects/settings/AgentInstructions"),
);
const AccessPage = lazy(
	() => import("../features/projects/settings/AccessPage"),
);
const SharePage = lazy(() => import("../features/projects/settings/SharePage"));
// The read-only board behind a public link: no session, no shell, its own chunk.
const PublicBoardPage = lazy(
	() => import("../features/public/PublicBoardPage"),
);
const LabelsPage = lazy(() => import("../features/settings/LabelsPage"));
const ProjectEditorOnly = lazy(() =>
	import("../features/projects/ProjectEditorOnly").then((m) => ({
		default: m.ProjectEditorOnly,
	})),
);
const SettingsLayout = lazy(
	() => import("../features/settings/SettingsLayout"),
);
const WorkspacePage = lazy(() => import("../features/settings/WorkspacePage"));
const MembersPage = lazy(() => import("../features/settings/MembersPage"));
const TeamsPage = lazy(() => import("../features/settings/TeamsPage"));
const InvitationsPage = lazy(
	() => import("../features/settings/InvitationsPage"),
);
const IntegrationsLayout = lazy(
	() => import("../features/settings/IntegrationsLayout"),
);
const WebhooksPage = lazy(() => import("../features/settings/WebhooksPage"));
const GithubPage = lazy(() => import("../features/settings/GithubPage"));
const ImportPage = lazy(() => import("../features/settings/ImportPage"));
const ExportPage = lazy(() => import("../features/settings/ExportPage"));
const AgentMembersPage = lazy(
	() => import("../features/agents/AgentMembersPage"),
);
const ConsentPage = lazy(() => import("../features/oauth/ConsentPage"));
const AgentsSettingsPage = lazy(
	() => import("../features/agents/AgentsSettingsPage"),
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
const InstanceAdminOnly = lazy(() =>
	import("../features/admin/InstanceAdminOnly").then((m) => ({
		default: m.InstanceAdminOnly,
	})),
);
const AppearancePage = lazy(
	() => import("../features/appearance/AppearancePage"),
);
const WorkspaceAppearancePage = lazy(
	() => import("../features/appearance/WorkspaceAppearancePage"),
);
const AdminLayout = lazy(() => import("../features/admin/AdminLayout"));
const PeoplePage = lazy(() => import("../features/admin/PeoplePage"));
const WorkspacesPage = lazy(() => import("../features/admin/WorkspacesPage"));
const MailPage = lazy(() => import("../features/admin/MailPage"));
const LicensePage = lazy(() => import("../features/admin/LicensePage"));
// An extension's pages; the slot and its chunk load only when a module is there.
const ExtensionPage = lazy(() =>
	import("../extensions/Slot").then((m) => ({ default: m.ExtensionPage })),
);
const ExtensionLayoutPage = lazy(() =>
	import("../extensions/Slot").then((m) => ({
		default: m.ExtensionLayoutPage,
	})),
);
// Dev-only: the condition is a build-time constant, so the gallery never reaches production.
const UiGallery = import.meta.env.DEV
	? lazy(() => import("../dev/UiGallery"))
	: null;

/**
 * Route map
 *   /setup /login /reset /reset/:token /invite/:token   public (everything first needs setupDone)
 *   /verify-email/:token                                public: opening it confirms the email
 *   /unsubscribe/:token                                 public: a button turns off what that mail was about
 *   /public/:token                                      public, no session and no shell: a project's board, read-only (Ajustes → Compartir)
 *   /                                                   session → last or first workspace
 *   /w/:ws                                              session → projects page (the workspace home)
 *   /w/:ws/inbox                                        session → the notices of the person (mentions, assignments, comments), unread first
 *   /w/:ws/my                                           session → my open tasks across the projects (list, grouped by project)
 *   /w/:ws/tasks                                        session → every task of the readable projects (list, grouped by project)
 *   /w/:ws/my/board, /w/:ws/tasks/board                 session → the same pages as a board (a column per category of status)
 *   /w/:ws/roadmap                                      session → the workspace's epics and milestones on a timeline or a table, read-only
 *   /w/:ws/milestones                                   session, not a guest → the workspace's milestones with their progress (a guest: not found)
 *   /w/:ws/p/:key                                       session → the project's last layout, the board at first (a previous key is replaced)
 *   /w/:ws/p/:key/board                                 session → the project's tasks as columns, one per status
 *   /w/:ws/p/:key/list                                  session → the project's tasks, grouped and sorted
 *   /w/:ws/p/:key/backlog                               session → the open tasks outside any running or next cycle, reorderable
 *   /w/:ws/p/:key/timeline                              session → the dated tasks as bars by epic, their "blocks" dependencies, a tray of undated ones
 *   /w/:ws/p/:key/calendar[?month=YYYY-MM]              session → the month by due date (six weeks); a guest or an archived project: read-only
 *   /w/:ws/p/:key/cycles[/:number]                      session → the cycles of the project / one cycle with its tasks
 *   /w/:ws/t/:ref                                       session → one task (a previous reference is replaced)
 *   /w/:ws/settings/{workspace,appearance,invitations}  session + workspace admin
 *   /w/:ws/p/:key/settings[/statuses|/access]          session, not a guest, project not archived
 *   /w/:ws/p/:key/settings/share                        session, `project.share` (anyone else: not found); archived too, to see or turn off its link
 *   /w/:ws/p/:key/settings/{fields,templates,cycles}    session, project not archived (a guest sees it read-only)
 *   /w/:ws/settings/{members,teams,labels}              session, not a guest
 *   /w/:ws/settings/agents                              session, not a guest
 *   /w/:ws/settings/agent-members                       session + workspace admin
 *   /w/:ws/settings/integrations[/webhooks|/github|/import|/export]  session + workspace admin: the workspace's webhooks, GitHub repositories, imports from Jira/Linear/Trello and its export (the index goes to webhooks)
 *   /oauth/consent                                      session (no shell): the OAuth consent step
 *   /settings/profile                                   session
 *   /admin/{people,workspaces,appearance,mail,license}  session + installation admin (anyone else: not found)
 *   /w/:ws/ext/:id/*, /admin/ext/:id/*,                  the active extension's pages and tabs (its routes decide what
 *   /w/:ws/settings/ext/:id/*, /w/:ws/p/:key/ext/:id/*   is there; another id or no extension: not found)
 *   /w/:ws/p/:key/view/ext:<id>.<name>                   session → the extension's layout of the project (without it: the list)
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
					<Route path="/verify-email/:token" element={<VerifyEmailPage />} />
					<Route path="/unsubscribe/:token" element={<UnsubscribePage />} />
					<Route path="/public/:token" element={<PublicBoardPage />} />
					<Route element={<RequireSession />}>
						<Route path="/oauth/consent" element={<ConsentPage />} />
						<Route element={<Shell />}>
							<Route path="/" element={<RootRedirect />} />
							<Route path="/w/:ws" element={<ProjectsPage />} />
							<Route path="/w/:ws/inbox" element={<InboxPage />} />
							<Route path="/w/:ws/my" element={<MyTasksPage />} />
							<Route
								path="/w/:ws/my/board"
								element={<MyTasksPage layout="board" />}
							/>
							<Route path="/w/:ws/tasks" element={<AllTasksPage />} />
							<Route
								path="/w/:ws/tasks/board"
								element={<AllTasksPage layout="board" />}
							/>
							<Route path="/w/:ws/milestones" element={<MilestonesPage />} />
							<Route path="/w/:ws/roadmap" element={<RoadmapPage />} />
							<Route
								path="/w/:ws/ext/:extId/*"
								element={<ExtensionPage slot="routes" />}
							/>
							<Route path="/w/:ws/p/:key" element={<ProjectLayout />}>
								<Route index element={<ProjectIndexRedirect />} />
								<Route path="board" element={<BoardPage />} />
								<Route path="list" element={<ProjectTasksPage />} />
								<Route path="backlog" element={<BacklogPage />} />
								<Route path="timeline" element={<TimelinePage />} />
								<Route path="calendar" element={<CalendarPage />} />
								<Route path="cycles" element={<CyclesPage />} />
								<Route path="cycles/:number" element={<CycleDetailPage />} />
								<Route path="view/:layout" element={<ExtensionLayoutPage />} />
								<Route
									path="ext/:extId/*"
									element={<ExtensionPage slot="projectTabs" />}
								/>
								{/* Archived projects get only Compartir (to turn a link off): every other section bounces itself. */}
								<Route
									path="settings"
									element={
										<ProjectEditorOnly allowReaders allowArchived>
											<ProjectSettingsLayout />
										</ProjectEditorOnly>
									}
								>
									<Route
										index
										element={
											<ProjectEditorOnly>
												<GeneralPage />
											</ProjectEditorOnly>
										}
									/>
									<Route
										path="statuses"
										element={
											<ProjectEditorOnly>
												<StatusesPage />
											</ProjectEditorOnly>
										}
									/>
									<Route
										path="fields"
										element={
											<ProjectEditorOnly allowReaders>
												<FieldsPage />
											</ProjectEditorOnly>
										}
									/>
									<Route
										path="templates"
										element={
											<ProjectEditorOnly allowReaders>
												<TemplatesPage />
											</ProjectEditorOnly>
										}
									/>
									<Route
										path="cycles"
										element={
											<ProjectEditorOnly allowReaders>
												<CycleSettingsPage />
											</ProjectEditorOnly>
										}
									/>
									<Route
										path="access"
										element={
											<ProjectEditorOnly>
												<AccessPage />
											</ProjectEditorOnly>
										}
									/>
									<Route path="share" element={<SharePage />} />
									<Route
										path="agents"
										element={
											<ProjectEditorOnly>
												<AgentInstructions />
											</ProjectEditorOnly>
										}
									/>
								</Route>
								<Route path="*" element={<NotFound />} />
							</Route>
							<Route path="/w/:ws/t/:ref" element={<TaskDetailPage />} />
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
									path="/w/:ws/settings/labels"
									element={
										<NotGuest>
											<LabelsPage />
										</NotGuest>
									}
								/>
								<Route
									path="/w/:ws/settings/agents"
									element={
										<NotGuest>
											<AgentsSettingsPage />
										</NotGuest>
									}
								/>
								<Route
									path="/w/:ws/settings/agent-members"
									element={
										<AdminOnly>
											<AgentMembersPage />
										</AdminOnly>
									}
								/>
								<Route
									path="/w/:ws/settings/integrations"
									element={
										<AdminOnly>
											<IntegrationsLayout />
										</AdminOnly>
									}
								>
									<Route index element={<Navigate to="webhooks" replace />} />
									<Route path="webhooks" element={<WebhooksPage />} />
									<Route path="github" element={<GithubPage />} />
									<Route path="import" element={<ImportPage />} />
									<Route path="export" element={<ExportPage />} />
								</Route>
								<Route
									path="/w/:ws/settings/appearance"
									element={
										<AdminOnly>
											<WorkspaceAppearancePage />
										</AdminOnly>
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
								<Route
									path="/w/:ws/settings/ext/:extId/*"
									element={<ExtensionPage slot="settingsTabs" />}
								/>
								<Route path="/settings/profile" element={<ProfilePage />} />
							</Route>
							<Route
								path="/admin"
								element={
									<InstanceAdminOnly>
										<AdminLayout />
									</InstanceAdminOnly>
								}
							>
								<Route index element={<Navigate to="people" replace />} />
								<Route path="people" element={<PeoplePage />} />
								<Route path="workspaces" element={<WorkspacesPage />} />
								<Route path="appearance" element={<AppearancePage />} />
								<Route path="mail" element={<MailPage />} />
								<Route path="license" element={<LicensePage />} />
								<Route
									path="ext/:extId/*"
									element={<ExtensionPage slot="adminTabs" />}
								/>
								<Route path="*" element={<NotFound />} />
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
