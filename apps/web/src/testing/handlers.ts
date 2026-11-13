import type {
	InstanceDTO,
	InvitationDTO,
	InvitationPreviewDTO,
	LabelDTO,
	MeDTO,
	MemberDTO,
	MeUserDTO,
	PersonDTO,
	ProjectAccessDTO,
	ProjectDTO,
	ProjectVisibility,
	Role,
	StatusDTO,
	TaskDetailDTO,
	TaskSummaryDTO,
	TeamDTO,
	UserDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { suggestProjectKey } from "@cactusdeck/pulso-shared";
import { delay, HttpResponse, http } from "msw";
import {
	makeInstance,
	makeInvitation,
	makeMember,
	makeProject,
	makeStatuses,
	makeTeam,
	makeUser,
	makeWorkspace,
} from "./fixtures";

const BASE = "/api/v1";

/** In-memory stand-in for the server. Typed from the shared DTOs, so it cannot drift from them. */
export interface FakeDb {
	instance: InstanceDTO;
	/** Password per user id. */
	passwords: Record<string, string>;
	users: UserDTO[];
	/** Signed-in user id, or null. */
	session: string | null;
	workspaces: WorkspaceDTO[];
	members: Record<string, MemberDTO[]>;
	teams: Record<string, TeamDTO[]>;
	invitations: InvitationDTO[];
	/** Every project of every workspace, archived ones included. */
	projects: ProjectDTO[];
	/** Ids of the projects a signed-in guest was given (guests see nothing else). */
	guestGrants: string[];
	/** Team ids per project id, for restricted projects. */
	projectTeams: Record<string, string[]>;
	/** Statuses of every project; `taskCount` is computed from `tasks` when they are served. */
	statuses: StatusDTO[];
	/** Every task of every project, deleted ones excluded. */
	tasks: TaskSummaryDTO[];
	/** Descriptions by task id (summaries carry none). */
	descriptions: Record<string, string>;
	labels: LabelDTO[];
	/** Previous project keys: old key to project id (the server keeps them as aliases). */
	oldKeys: Record<string, string>;
	/** Preview per token; "expired" answers 410. */
	previews: Record<string, InvitationPreviewDTO | "expired">;
	/** Every non-GET request, in order. */
	calls: { method: string; path: string; body: unknown }[];
	nextId: number;
	/** Paths of the GET requests the backend answered, in order. */
	reads: string[];
	/** Milliseconds every team-membership change takes to answer. */
	latency: number;
	/** Whether new invitations are emailed. */
	emailed: boolean;
	/** The token POST /setup needs when `instance.setupTokenRequired` is on. */
	setupToken: string;
	/** Overrides: error answered for `METHOD /path` (path relative to /api/v1). */
	failures: Record<
		string,
		{ status: number; code: string; message: string; details?: unknown }
	>;
}

/** A signed-in admin (Ana) of workspace "acme", with one other member (Beto). */
export function makeDb(over: Partial<FakeDb> = {}): FakeDb {
	const ana = makeUser();
	const beto = makeUser({
		id: "u2",
		name: "Beto Ruiz",
		email: "beto@example.com",
	});
	const ws = makeWorkspace();
	return {
		instance: makeInstance(),
		passwords: { u1: "correct-horse-1", u2: "correct-horse-2" },
		users: [ana, beto],
		session: "u1",
		workspaces: [ws],
		members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
		teams: { w1: [] },
		invitations: [],
		projects: [
			makeProject(),
			makeProject({
				id: "p2",
				key: "OPS",
				name: "Operaciones",
				color: "blue",
				icon: "briefcase",
				description: "",
			}),
			makeProject({
				id: "p3",
				key: "OLD",
				name: "Archivo viejo",
				color: "brown",
				icon: "book",
				description: "Ya terminó",
				archivedAt: 1_700_000_100_000,
			}),
		],
		guestGrants: [],
		projectTeams: {},
		statuses: [...makeStatuses("p1"), ...makeStatuses("p2")],
		tasks: [],
		descriptions: {},
		labels: [],
		oldKeys: {},
		previews: {},
		calls: [],
		reads: [],
		latency: 0,
		nextId: 100,
		emailed: false,
		setupToken: "setup-secret",
		failures: {},
		...over,
	};
}

const err = (
	status: number,
	code: string,
	message: string,
	details?: unknown,
) =>
	HttpResponse.json(
		{ error: { code, message, ...(details ? { details } : {}) } },
		{ status },
	);

const NO_CONTENT = () => new HttpResponse(null, { status: 204 });

export function handlersFor(db: FakeDb) {
	const rec = async (method: string, request: Request) => {
		let body: unknown;
		try {
			body = await request.clone().json();
		} catch {
			body = undefined;
		}
		db.calls.push({
			method,
			path: new URL(request.url).pathname.slice(BASE.length),
			body,
		});
		return body as Record<string, unknown> | undefined;
	};
	const failure = (method: string, path: string) => {
		const f = db.failures[`${method} ${path}`];
		return f ? err(f.status, f.code, f.message, f.details) : null;
	};
	const me = () => db.users.find((u) => u.id === db.session) ?? null;
	/** Whoever has a stored password has one; accounts made by other means do not. */
	const meUser = (user: UserDTO): MeUserDTO => ({
		...user,
		hasPassword: db.passwords[user.id] !== undefined,
	});
	const unauth = () => err(401, "unauthenticated", "Necesitas iniciar sesión");
	const ws = (ref: string | readonly string[] | undefined) =>
		db.workspaces.find((w) => w.id === ref || w.slug === ref);
	const roleIn = (wsId: string) =>
		db.members[wsId]?.find((m) => m.user.id === db.session)?.role;
	const isAdmin = (wsId: string) => roleIn(wsId) === "admin";
	const forbidden = () =>
		err(403, "forbidden", "No tienes permiso para hacer eso");
	const id = (prefix: string) => `${prefix}${db.nextId++}`;
	/** What the signed-in person may read: everything for members, only the granted ones for a guest. */
	const visibleProjects = (wsId: string) =>
		db.projects
			.filter(
				(p) =>
					p.workspaceId === wsId &&
					(roleIn(wsId) !== "guest" || db.guestGrants.includes(p.id)),
			)
			.sort((a, b) => a.name.localeCompare(b.name));

	/** A project's statuses in position order, with the live task count of each. */
	const statusesOf = (projectId: string): StatusDTO[] =>
		db.statuses
			.filter((x) => x.projectId === projectId)
			.sort((a, b) => (a.position < b.position ? -1 : 1))
			.map((x) => ({
				...x,
				taskCount: db.tasks.filter((task) => task.statusId === x.id).length,
			}));

	const meDto = (): MeDTO | null => {
		const user = me();
		if (!user) return null;
		return {
			user: meUser(user),
			workspaces: db.workspaces.flatMap((workspace) => {
				const role = db.members[workspace.id]?.find(
					(m) => m.user.id === user.id,
				)?.role;
				return role ? [{ workspace, role }] : [];
			}),
		};
	};

	return [
		http.get(`${BASE}/instance`, () => HttpResponse.json(db.instance)),

		http.post(`${BASE}/setup`, async ({ request }) => {
			const b = (await rec("POST", request)) as Record<string, string>;
			if (db.instance.setupTokenRequired && b.setupToken !== db.setupToken) {
				return err(
					403,
					"setup_token_required",
					"Para configurar Pulso usa el enlace que aparece en la consola del servidor",
				);
			}
			const bad = failure("POST", "/setup");
			if (bad) return bad;
			const user = makeUser({
				id: id("u"),
				name: b.name ?? "",
				email: b.email ?? null,
				isInstanceAdmin: true,
				locale: b.locale === "en" ? "en" : "es",
			});
			const workspace = makeWorkspace({
				id: id("w"),
				name: b.workspaceName ?? "",
				slug: (b.workspaceName ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-"),
			});
			db.users.push(user);
			db.passwords[user.id] = b.password ?? "";
			db.workspaces.push(workspace);
			db.members[workspace.id] = [makeMember(user, "admin")];
			db.teams[workspace.id] = [];
			db.instance = {
				...db.instance,
				name: b.instanceName ?? "",
				setupDone: true,
				setupTokenRequired: false,
			};
			db.session = user.id;
			return HttpResponse.json({ user, workspace }, { status: 201 });
		}),

		http.post(`${BASE}/auth/login`, async ({ request }) => {
			const b = (await rec("POST", request)) as Record<string, string>;
			const bad = failure("POST", "/auth/login");
			if (bad) return bad;
			const user = db.users.find(
				(u) => u.email === b.email?.trim().toLowerCase(),
			);
			if (!user || db.passwords[user.id] !== b.password) {
				return err(401, "unauthenticated", "Correo o contraseña incorrectos");
			}
			db.session = user.id;
			return HttpResponse.json(user);
		}),
		http.post(`${BASE}/auth/logout`, async ({ request }) => {
			await rec("POST", request);
			const bad = failure("POST", "/auth/logout");
			if (bad) return bad;
			db.session = null;
			return NO_CONTENT();
		}),
		http.get(`${BASE}/auth/me`, () => {
			const dto = meDto();
			return dto ? HttpResponse.json(dto) : unauth();
		}),
		http.patch(`${BASE}/auth/me`, async ({ request }) => {
			const b = (await rec("PATCH", request)) as Partial<UserDTO>;
			const user = me();
			if (!user) return unauth();
			const bad = failure("PATCH", "/auth/me");
			if (bad) return bad;
			const next = { ...user, ...b };
			db.users = db.users.map((u) => (u.id === user.id ? next : u));
			for (const list of Object.values(db.members)) {
				for (const m of list) if (m.user.id === user.id) m.user = next;
			}
			return HttpResponse.json(meUser(next));
		}),
		http.post(`${BASE}/auth/password`, async ({ request }) => {
			const b = (await rec("POST", request)) as Record<string, string>;
			const user = me();
			if (!user) return unauth();
			const bad = failure("POST", "/auth/password");
			if (bad) return bad;
			if (db.passwords[user.id] !== b.currentPassword) {
				return err(422, "validation", "La contraseña actual no es correcta", {
					field: "currentPassword",
				});
			}
			db.passwords[user.id] = b.newPassword ?? "";
			return NO_CONTENT();
		}),
		http.post(`${BASE}/auth/password-reset/request`, async ({ request }) => {
			await rec("POST", request);
			return failure("POST", "/auth/password-reset/request") ?? NO_CONTENT();
		}),
		http.post(`${BASE}/auth/password-reset/confirm`, async ({ request }) => {
			const b = (await rec("POST", request)) as Record<string, string>;
			const bad = failure("POST", "/auth/password-reset/confirm");
			if (bad) return bad;
			if (b.token === "dead")
				return err(410, "expired", "Este enlace ya no sirve");
			return NO_CONTENT();
		}),

		http.get(`${BASE}/workspaces/:ws`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			return w && roleIn(w.id)
				? HttpResponse.json(w)
				: err(404, "not_found", "No encontrado");
		}),
		http.patch(`${BASE}/workspaces/:ws`, async ({ request, params }) => {
			const b = (await rec("PATCH", request)) as Partial<WorkspaceDTO>;
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			if (!isAdmin(w.id)) return forbidden();
			const bad = failure("PATCH", `/workspaces/${w.id}`);
			if (bad) return bad;
			Object.assign(w, b);
			return HttpResponse.json(w);
		}),

		http.get(`${BASE}/workspaces/:ws/members`, ({ params }) => {
			db.reads.push(`/workspaces/${params.ws}/members`);
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			// The server gives guests only `workspace.read`.
			if (roleIn(w.id) === "guest") return forbidden();
			return (
				failure("GET", `/workspaces/${w.id}/members`) ??
				HttpResponse.json(db.members[w.id] ?? [])
			);
		}),
		http.patch(
			`${BASE}/workspaces/:ws/members/:userId`,
			async ({ request, params }) => {
				const b = (await rec("PATCH", request)) as { role: Role };
				if (!me()) return unauth();
				const w = ws(params.ws);
				if (!w) return err(404, "not_found", "No encontrado");
				if (!isAdmin(w.id)) return forbidden();
				const list = db.members[w.id] ?? [];
				const m = list.find((x) => x.user.id === params.userId);
				if (!m) return err(404, "not_found", "No encontrado");
				if (
					m.role === "admin" &&
					b.role !== "admin" &&
					list.filter((x) => x.role === "admin").length === 1
				) {
					return err(
						409,
						"conflict",
						"El espacio necesita al menos un administrador",
					);
				}
				m.role = b.role;
				return HttpResponse.json(m);
			},
		),
		http.delete(
			`${BASE}/workspaces/:ws/members/:userId`,
			async ({ request, params }) => {
				await rec("DELETE", request);
				if (!me()) return unauth();
				const w = ws(params.ws);
				if (!w) return err(404, "not_found", "No encontrado");
				if (!isAdmin(w.id)) return forbidden();
				const list = db.members[w.id] ?? [];
				const m = list.find((x) => x.user.id === params.userId);
				if (
					m?.role === "admin" &&
					list.filter((x) => x.role === "admin").length === 1
				) {
					return err(
						409,
						"conflict",
						"El espacio necesita al menos un administrador",
					);
				}
				db.members[w.id] = list.filter((x) => x.user.id !== params.userId);
				return NO_CONTENT();
			},
		),
		http.post(
			`${BASE}/workspaces/:ws/members/:userId/password-reset`,
			async ({ request, params }) => {
				await rec("POST", request);
				if (!me()) return unauth();
				const bad = failure(
					"POST",
					`/workspaces/${params.ws}/members/${params.userId}/password-reset`,
				);
				if (bad) return bad;
				return HttpResponse.json(
					{ url: `http://localhost/reset/tok-${params.userId}` },
					{ status: 201 },
				);
			},
		),

		http.post(`${BASE}/workspaces/:ws/leave`, async ({ request, params }) => {
			await rec("POST", request);
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			const list = db.members[w.id] ?? [];
			const mine = list.find((x) => x.user.id === db.session);
			if (
				mine?.role === "admin" &&
				list.filter((x) => x.role === "admin").length === 1
			) {
				return err(
					409,
					"conflict",
					"El espacio necesita al menos un administrador",
				);
			}
			db.members[w.id] = list.filter((x) => x.user.id !== db.session);
			return NO_CONTENT();
		}),

		http.get(`${BASE}/workspaces/:ws/teams`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			if (roleIn(w.id) === "guest") return forbidden();
			return (
				failure("GET", `/workspaces/${w.id}/teams`) ??
				HttpResponse.json(db.teams[w.id] ?? [])
			);
		}),
		http.post(`${BASE}/workspaces/:ws/teams`, async ({ request, params }) => {
			const b = (await rec("POST", request)) as { name: string };
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			if (!isAdmin(w.id)) return forbidden();
			const bad = failure("POST", `/workspaces/${w.id}/teams`);
			if (bad) return bad;
			const team = makeTeam({ id: id("t"), name: b.name, memberIds: [] });
			db.teams[w.id] = [...(db.teams[w.id] ?? []), team];
			return HttpResponse.json(team, { status: 201 });
		}),
		http.patch(`${BASE}/teams/:id`, async ({ request, params }) => {
			const b = (await rec("PATCH", request)) as { name: string };
			if (!me()) return unauth();
			const team = Object.values(db.teams)
				.flat()
				.find((x) => x.id === params.id);
			if (!team) return err(404, "not_found", "No encontrado");
			team.name = b.name;
			return HttpResponse.json(team);
		}),
		http.delete(`${BASE}/teams/:id`, async ({ request, params }) => {
			await rec("DELETE", request);
			if (!me()) return unauth();
			for (const k of Object.keys(db.teams)) {
				db.teams[k] = (db.teams[k] ?? []).filter((x) => x.id !== params.id);
			}
			return NO_CONTENT();
		}),
		http.put(
			`${BASE}/teams/:id/members/:userId`,
			async ({ request, params }) => {
				await rec("PUT", request);
				await delay(db.latency);
				if (!me()) return unauth();
				const team = Object.values(db.teams)
					.flat()
					.find((x) => x.id === params.id);
				if (!team) return err(404, "not_found", "No encontrado");
				if (!team.memberIds.includes(String(params.userId)))
					team.memberIds.push(String(params.userId));
				return HttpResponse.json(team);
			},
		),
		http.delete(
			`${BASE}/teams/:id/members/:userId`,
			async ({ request, params }) => {
				await rec("DELETE", request);
				await delay(db.latency);
				if (!me()) return unauth();
				const team = Object.values(db.teams)
					.flat()
					.find((x) => x.id === params.id);
				if (!team) return err(404, "not_found", "No encontrado");
				team.memberIds = team.memberIds.filter((x) => x !== params.userId);
				return NO_CONTENT();
			},
		),

		// ---- projects ----
		http.get(`${BASE}/workspaces/:ws/projects`, ({ request, params }) => {
			db.reads.push(`/workspaces/${params.ws}/projects`);
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w || !roleIn(w.id)) return err(404, "not_found", "No encontrado");
			const flag = new URL(request.url).searchParams.get("archived");
			if (flag !== null && !["1", "true", "0", "false"].includes(flag)) {
				return err(422, "validation", "Valor no válido", {
					field: "archived",
					valid: ["1", "true", "0", "false"],
				});
			}
			const archived = flag === "1" || flag === "true";
			return (
				failure("GET", `/workspaces/${w.id}/projects`) ??
				HttpResponse.json(
					visibleProjects(w.id).filter(
						(p) => (p.archivedAt !== null) === archived,
					),
				)
			);
		}),
		http.post(
			`${BASE}/workspaces/:ws/projects`,
			async ({ request, params }) => {
				const b = (await rec("POST", request)) as Partial<ProjectDTO> & {
					key?: string;
					teamIds?: string[];
				};
				if (!me()) return unauth();
				const w = ws(params.ws);
				if (!w || !roleIn(w.id)) return err(404, "not_found", "No encontrado");
				if (roleIn(w.id) === "guest") return forbidden();
				const bad = failure("POST", `/workspaces/${w.id}/projects`);
				if (bad) return bad;
				const taken = db.projects
					.filter((p) => p.workspaceId === w.id)
					.map((p) => p.key);
				const key = (
					b.key ?? suggestProjectKey(b.name ?? "", taken)
				).toUpperCase();
				if (taken.includes(key)) {
					return err(409, "conflict", "Esa clave ya está en uso", {
						field: "key",
						suggestion: suggestProjectKey(key.replace(/[0-9]+$/, ""), taken),
					});
				}
				const project = makeProject({
					id: id("p"),
					workspaceId: w.id,
					key,
					name: b.name ?? "",
					color: b.color ?? "green",
					icon: b.icon ?? "box",
					description: b.description ?? "",
					visibility: b.visibility ?? "workspace",
				});
				db.projects.push(project);
				if (b.teamIds?.length) db.projectTeams[project.id] = b.teamIds;
				return HttpResponse.json({ ...project, statuses: [] }, { status: 201 });
			},
		),
		http.get(`${BASE}/workspaces/:ws/projects/:ref`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			const ref = String(params.ref);
			const visible = visibleProjects(w.id);
			const project =
				visible.find((p) => p.id === ref || p.key === ref.toUpperCase()) ??
				visible.find((p) => p.id === db.oldKeys[ref.toUpperCase()]);
			return project
				? HttpResponse.json({ ...project, statuses: statusesOf(project.id) })
				: err(404, "not_found", "No encontramos ese proyecto");
		}),
		http.patch(`${BASE}/projects/:id`, async ({ request, params }) => {
			const b = (await rec("PATCH", request)) as Partial<ProjectDTO>;
			if (!me()) return unauth();
			const project = db.projects.find((p) => p.id === params.id);
			if (!project || !roleIn(project.workspaceId))
				return err(404, "not_found", "No encontramos ese proyecto");
			if (roleIn(project.workspaceId) === "guest") return forbidden();
			const bad = failure("PATCH", `/projects/${project.id}`);
			if (bad) return bad;
			if (project.archivedAt !== null)
				return err(409, "conflict", "El proyecto está archivado");
			const key = b.key?.toUpperCase();
			if (key && key !== project.key) {
				const taken = db.projects
					.filter((p) => p.workspaceId === project.workspaceId)
					.map((p) => p.key);
				if (taken.includes(key)) {
					return err(409, "conflict", "Esa clave ya está en uso", {
						field: "key",
						suggestion: suggestProjectKey(key.replace(/[0-9]+$/, ""), taken),
					});
				}
			}
			Object.assign(project, b, key ? { key } : {});
			return HttpResponse.json(project);
		}),
		...(["archive", "unarchive"] as const).map((action) =>
			http.post(
				`${BASE}/projects/:id/${action}`,
				async ({ request, params }) => {
					await rec("POST", request);
					if (!me()) return unauth();
					const project = db.projects.find((p) => p.id === params.id);
					if (!project || !roleIn(project.workspaceId))
						return err(404, "not_found", "No encontramos ese proyecto");
					if (roleIn(project.workspaceId) === "guest") return forbidden();
					const bad = failure("POST", `/projects/${project.id}/${action}`);
					if (bad) return bad;
					project.archivedAt = action === "archive" ? Date.now() : null;
					return HttpResponse.json(project);
				},
			),
		),
		http.get(`${BASE}/projects/:id/access`, ({ params }) => {
			if (!me()) return unauth();
			const project = db.projects.find((p) => p.id === params.id);
			if (!project || !roleIn(project.workspaceId))
				return err(404, "not_found", "No encontramos ese proyecto");
			const access: ProjectAccessDTO = {
				visibility: project.visibility,
				teamIds: db.projectTeams[project.id] ?? [],
				memberIds: [],
			};
			return HttpResponse.json(access);
		}),
		http.put(`${BASE}/projects/:id/access`, async ({ request, params }) => {
			const b = (await rec("PUT", request)) as ProjectAccessDTO;
			if (!me()) return unauth();
			const project = db.projects.find((p) => p.id === params.id);
			if (!project || !roleIn(project.workspaceId))
				return err(404, "not_found", "No encontramos ese proyecto");
			if (roleIn(project.workspaceId) === "guest") return forbidden();
			project.visibility = b.visibility as ProjectVisibility;
			db.projectTeams[project.id] = b.teamIds;
			return HttpResponse.json(b);
		}),
		http.get(`${BASE}/projects/:id/people`, ({ params }) => {
			if (!me()) return unauth();
			const project = db.projects.find((p) => p.id === params.id);
			if (!project || !roleIn(project.workspaceId))
				return err(404, "not_found", "No encontramos ese proyecto");
			const people: PersonDTO[] = (db.members[project.workspaceId] ?? []).map(
				(m) => ({
					id: m.user.id,
					name: m.user.name,
					avatarUrl: m.user.avatarUrl,
					kind: m.user.kind,
					disabled: m.user.disabled,
					role: m.role,
					hasAccess: true,
				}),
			);
			return HttpResponse.json(people);
		}),

		// ---- labels and tasks ----
		http.get(`${BASE}/workspaces/:ws/labels`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w || !roleIn(w.id)) return err(404, "not_found", "No encontrado");
			return HttpResponse.json(db.labels.filter((l) => l.workspaceId === w.id));
		}),
		http.get(`${BASE}/projects/:id/tasks`, ({ request, params }) => {
			const url = new URL(request.url);
			db.reads.push(`/projects/${params.id}/tasks${url.search}`);
			if (!me()) return unauth();
			const project = db.projects.find((p) => p.id === params.id);
			if (
				!project ||
				!visibleProjects(project.workspaceId).some((p) => p.id === project.id)
			)
				return err(404, "not_found", "No encontramos ese proyecto");
			const bad = failure("GET", `/projects/${project.id}/tasks`);
			if (bad) return bad;
			const limit = Number(url.searchParams.get("limit") ?? 100);
			if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
				return err(422, "validation", "Valor no válido", { field: "limit" });
			}
			const cursor = url.searchParams.get("cursor");
			const offset = cursor === null ? 0 : Number(cursor);
			if (!Number.isInteger(offset) || offset < 0) {
				return err(422, "validation", "Cursor no válido", { field: "cursor" });
			}
			const statusId = url.searchParams.get("statusId");
			const all = db.tasks
				.filter(
					(task) =>
						task.projectId === project.id &&
						(statusId === null || task.statusId === statusId),
				)
				.sort((a, b) => (a.rank < b.rank ? -1 : 1));
			const items = all.slice(offset, offset + limit);
			const next = offset + limit;
			return HttpResponse.json({
				items,
				total: all.length,
				nextCursor: next < all.length ? String(next) : null,
			});
		}),
		http.post(`${BASE}/tasks`, async ({ request }) => {
			const b = (await rec("POST", request)) as {
				projectId: string;
				title?: string;
				description?: string;
				statusId?: string;
				priority?: TaskSummaryDTO["priority"];
				assigneeIds?: string[];
				labelIds?: string[];
			};
			if (!me()) return unauth();
			const project = db.projects.find((p) => p.id === b.projectId);
			if (
				!project ||
				!visibleProjects(project.workspaceId).some((p) => p.id === project.id)
			)
				return err(404, "not_found", "No encontramos ese proyecto");
			if (roleIn(project.workspaceId) === "guest") return forbidden();
			const bad = failure("POST", "/tasks");
			if (bad) return bad;
			if (project.archivedAt !== null)
				return err(409, "conflict", "El proyecto está archivado");
			const title = (b.title ?? "").trim();
			if (title === "" || title.length > 200) {
				return err(422, "validation", "El título no es válido", {
					field: "title",
				});
			}
			const projectStatuses = statusesOf(project.id);
			const status = b.statusId
				? projectStatuses.find((x) => x.id === b.statusId)
				: projectStatuses.find((x) => x.category === "unstarted");
			if (!status) {
				return err(422, "validation", "Ese estado no existe en el proyecto", {
					field: "statusId",
				});
			}
			const inProject = db.tasks.filter(
				(task) => task.projectId === project.id,
			);
			const number = Math.max(0, ...inProject.map((task) => task.number)) + 1;
			const task: TaskSummaryDTO = {
				id: id("t"),
				ref: `${project.key}-${number}`,
				number,
				projectId: project.id,
				title,
				statusId: status.id,
				priority: b.priority ?? "none",
				assigneeIds: b.assigneeIds ?? [],
				primaryAssigneeId: null,
				labelIds: b.labelIds ?? [],
				estimate: null,
				startDate: null,
				dueDate: null,
				parentId: null,
				subtasks: { total: 0, done: 0 },
				// New tasks go to the end of their status.
				rank: `r${String(number).padStart(6, "0")}`,
				createdAt: Date.now(),
				updatedAt: Date.now(),
				completedAt: null,
			};
			db.tasks.push(task);
			db.descriptions[task.id] = b.description ?? "";
			const detail: TaskDetailDTO = {
				...task,
				description: b.description ?? "",
				createdBy: db.session,
				project: {
					id: project.id,
					key: project.key,
					name: project.name,
					color: project.color,
					icon: project.icon,
				},
				parent: null,
				subtaskRefs: [],
				relations: [],
				hiddenRelationCount: 0,
				attachments: [],
			};
			return HttpResponse.json(detail, { status: 201 });
		}),

		http.get(`${BASE}/workspaces/:ws/invitations`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			if (!isAdmin(w.id)) return forbidden();
			return (
				failure("GET", `/workspaces/${w.id}/invitations`) ??
				HttpResponse.json(db.invitations.filter((i) => i.workspaceId === w.id))
			);
		}),
		http.post(
			`${BASE}/workspaces/:ws/invitations`,
			async ({ request, params }) => {
				const b = (await rec("POST", request)) as {
					email?: string;
					role: Role;
					teamIds?: string[];
				};
				if (!me()) return unauth();
				const w = ws(params.ws);
				if (!w) return err(404, "not_found", "No encontrado");
				if (!isAdmin(w.id)) return forbidden();
				const bad = failure("POST", `/workspaces/${w.id}/invitations`);
				if (bad) return bad;
				// Same rule and answer as the server: guests cannot be in teams.
				if (b.role === "guest" && (b.teamIds?.length ?? 0) > 0) {
					return err(
						422,
						"validation",
						"Las personas invitadas como invitado no pueden estar en equipos",
						{ field: "teamIds" },
					);
				}
				const invitation = makeInvitation({
					id: id("i"),
					workspaceId: w.id,
					email: b.email ?? null,
					role: b.role,
					teamIds: b.teamIds ?? [],
				});
				db.invitations.push(invitation);
				return HttpResponse.json(
					{
						invitation,
						url: `http://localhost/invite/tok-${invitation.id}`,
						emailed: Boolean(b.email) && db.emailed,
					},
					{ status: 201 },
				);
			},
		),
		http.delete(`${BASE}/invitations/:id`, async ({ request, params }) => {
			await rec("DELETE", request);
			if (!me()) return unauth();
			db.invitations = db.invitations.filter((i) => i.id !== params.id);
			return NO_CONTENT();
		}),
		http.get(`${BASE}/invitations/by-token/:token`, ({ params }) => {
			const p = db.previews[String(params.token)];
			if (!p || p === "expired")
				return err(410, "expired", "Esta invitación ya no sirve");
			return HttpResponse.json(p);
		}),
		http.post(
			`${BASE}/invitations/by-token/:token/accept`,
			async ({ request, params }) => {
				const b = (await rec("POST", request)) as
					| Record<string, string>
					| undefined;
				const bad = failure(
					"POST",
					`/invitations/by-token/${params.token}/accept`,
				);
				if (bad) return bad;
				const p = db.previews[String(params.token)];
				if (!p || p === "expired")
					return err(410, "expired", "Esta invitación ya no sirve");
				const w = db.workspaces[0];
				if (!w) return err(404, "not_found", "No encontrado");
				let user = me();
				if (!user) {
					user = makeUser({
						id: id("u"),
						name: b?.name ?? "",
						email: p.email ?? b?.email ?? null,
						locale: b?.locale === "en" ? "en" : "es",
					});
					db.users.push(user);
					db.passwords[user.id] = b?.password ?? "";
					db.session = user.id;
				}
				db.members[w.id] = [
					...(db.members[w.id] ?? []),
					makeMember(user, p.role),
				];
				return HttpResponse.json({ user, workspace: w });
			},
		),
	];
}
