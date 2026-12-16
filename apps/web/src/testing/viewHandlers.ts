import type { ProjectDTO } from "@ocicat/shared";
import {
	CreateViewInput,
	EMPTY_FILTER,
	UpdateViewInput,
	ViewConfig,
	type ViewDTO,
} from "@ocicat/shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";
import type { TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";
const MAX_PER_SCOPE = 100;

/** A saved view as the server stores it: `config` is whatever was written, valid or not. */
export interface FakeView {
	id: string;
	workspaceId: string;
	projectId: string | null;
	ownerId: string | null;
	name: string;
	shared: boolean;
	config: unknown;
	createdAt: number;
	updatedAt: number;
}

/** The fake of the saved-view routes, copied from `apps/server/src/http/routes/views.ts` and core's `views.ts`. */
export function viewHandlers(db: FakeDb, h: TaskHandlerHelpers) {
	const { err } = h;
	const notFound = () => err(404, "not_found", "No encontramos esa vista");
	const noPermission = () =>
		err(403, "forbidden", "No tienes permiso para hacer esto");
	const archivedError = () =>
		err(409, "conflict", "El proyecto está archivado");
	const userId = () => (h.me() as { id: string } | null)?.id ?? null;

	/** What the server does with a stored config that no longer parses. */
	const defaultConfig = (projectId: string | null): ViewConfig => ({
		layout: "list",
		filter: EMPTY_FILTER,
		sort: { field: "rank", dir: "asc" },
		groupBy: projectId === null ? "project" : "status",
	});

	const toDto = (
		row: FakeView,
		manage: boolean,
		/** Whether the person may share in the view's scope (`canShare`). */
		share: boolean,
		project: ProjectDTO | null,
	): ViewDTO => {
		const parsed = ViewConfig.safeParse(row.config);
		const mine = row.ownerId !== null && row.ownerId === userId();
		return {
			id: row.id,
			workspaceId: row.workspaceId,
			projectId: row.projectId,
			ownerId: row.ownerId,
			name: row.name,
			shared: row.shared,
			config: parsed.success ? parsed.data : defaultConfig(row.projectId),
			mine,
			// An archived project's views are frozen; a shared view is its owner's
			// to edit only while they may still share there.
			canEdit:
				(project?.archivedAt ?? null) === null &&
				(row.shared ? manage || (mine && share) : mine),
			broken: !parsed.success,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
		};
	};

	const invalid = (
		issues: { path: PropertyKey[]; message: string }[],
		onlyMessage = false,
	) => {
		const list = issues.map((i) => ({
			field: i.path.join("."),
			path: i.path,
			message: i.message,
		}));
		const first = list[0];
		const field = first?.field ?? "";
		return err(
			422,
			"validation",
			field && !onlyMessage
				? `Valor no válido en «${field}»: ${first?.message}`
				: `Valor no válido: ${first?.message}`,
			{ field, issues: list },
		);
	};

	/** The workspace and, for a project view, the project, or the 404 the server answers. */
	const scopeOf = (
		wsRef: string | readonly string[] | undefined,
		projectId: string | null,
		hidden: () => Response,
	) => {
		const workspace = h.ws(wsRef);
		if (!workspace || !h.roleIn(workspace.id))
			return {
				reply: err(404, "not_found", "No encontramos ese espacio de trabajo"),
			};
		if (projectId === null) return { workspace, project: null };
		const project = db.projects.find(
			(p) => p.id === projectId && p.workspaceId === workspace.id,
		);
		if (!project || !h.canRead(project)) return { reply: hidden() };
		return { workspace, project: project as ProjectDTO | null };
	};
	const projectNotFound = () =>
		err(404, "not_found", "No encontramos ese proyecto");

	/** Editing or deleting somebody else's shared view: project.manage, or workspace.manage on a workspace view. */
	const canManageShared = (wsId: string, project: ProjectDTO | null) =>
		project ? h.canManage(project) : h.roleIn(wsId) === "admin";
	/** Sharing: project.write on a project, project.create on the workspace (never a guest). */
	const canShare = (wsId: string, project: ProjectDTO | null) =>
		project ? h.canWrite(project) : h.roleIn(wsId) !== "guest";

	const inScope = (wsId: string, projectId: string | null) =>
		db.views.filter((v) => v.workspaceId === wsId && v.projectId === projectId);
	const roomFor = (
		wsId: string,
		projectId: string | null,
		shared: boolean,
		owner: string | null,
	) => {
		const n = inScope(wsId, projectId).filter(
			(v) => v.shared === shared && (shared || v.ownerId === owner),
		).length;
		if (n < MAX_PER_SCOPE) return null;
		return err(
			409,
			"conflict",
			`Se alcanzó el máximo de ${MAX_PER_SCOPE} vistas ${shared ? "compartidas" : "personales"} en este ámbito`,
		);
	};

	const readBody = async (method: string, request: Request) => {
		const body = await h.rec(method, request);
		return body && typeof body === "object" && !Array.isArray(body)
			? body
			: ({} as Record<string, unknown>);
	};

	return [
		http.get(`${BASE}/workspaces/:ws/views`, ({ request, params }) => {
			const user = userId();
			if (!user) return h.unauth();
			const projectId = new URL(request.url).searchParams.get("projectId");
			const scope = scopeOf(params.ws, projectId, projectNotFound);
			if ("reply" in scope) return scope.reply;
			db.reads.push(new URL(request.url).pathname.slice(BASE.length));
			const bad = h.failure("GET", `/workspaces/${scope.workspace.id}/views`);
			if (bad) return bad;
			const manage = canManageShared(scope.workspace.id, scope.project);
			const share = canShare(scope.workspace.id, scope.project);
			return HttpResponse.json(
				inScope(scope.workspace.id, projectId)
					.filter((v) => v.shared || v.ownerId === user)
					.sort(
						(a, b) =>
							Number(b.shared) - Number(a.shared) ||
							a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
							a.id.localeCompare(b.id),
					)
					.map((v) => toDto(v, manage, share, scope.project)),
			);
		}),

		http.post(`${BASE}/workspaces/:ws/views`, async ({ request, params }) => {
			const body = await readBody("POST", request);
			const user = userId();
			if (!user) return h.unauth();
			const parsed = CreateViewInput.safeParse({
				...body,
				workspaceId: params.ws,
			});
			if (!parsed.success) return invalid(parsed.error.issues);
			const data = parsed.data;
			const scope = scopeOf(params.ws, data.projectId, projectNotFound);
			if ("reply" in scope) return scope.reply;
			const bad = h.failure("POST", `/workspaces/${scope.workspace.id}/views`);
			if (bad) return bad;
			const wsId = scope.workspace.id;
			if (data.shared && !canShare(wsId, scope.project)) return noPermission();
			if (scope.project && scope.project.archivedAt !== null)
				return archivedError();
			const full = roomFor(wsId, data.projectId, data.shared, user);
			if (full) return full;
			const now = Date.now();
			const row: FakeView = {
				id: h.id("v"),
				workspaceId: wsId,
				projectId: data.projectId,
				ownerId: user,
				name: data.name,
				shared: data.shared,
				config: data.config,
				createdAt: now,
				updatedAt: now,
			};
			db.views.push(row);
			return HttpResponse.json(toDto(row, true, true, scope.project), {
				status: 201,
			});
		}),

		http.patch(`${BASE}/views/:id`, async ({ request, params }) => {
			const body = await readBody("PATCH", request);
			const user = userId();
			if (!user) return h.unauth();
			const parsed = UpdateViewInput.safeParse(body);
			if (!parsed.success)
				return invalid(
					parsed.error.issues,
					parsed.error.issues[0]?.path.length === 0,
				);
			const data = parsed.data;
			const row = db.views.find((v) => v.id === params.id);
			if (!row) return notFound();
			const scope = scopeOf(row.workspaceId, row.projectId, notFound);
			if ("reply" in scope) return notFound();
			const isOwner = row.ownerId !== null && row.ownerId === user;
			if (!row.shared && !isOwner) return notFound();
			const bad = h.failure("PATCH", `/views/${row.id}`);
			if (bad) return bad;
			const manage = canManageShared(row.workspaceId, scope.project);
			if (row.shared && !isOwner && !manage) return noPermission();
			const sharing = data.shared === true && !row.shared;
			const unsharing = data.shared === false && row.shared;
			if (unsharing && !isOwner) return noPermission();
			const share = canShare(row.workspaceId, scope.project);
			if (sharing && !share) return noPermission();
			// A view that stays shared: its owner edits it only while they may still
			// share in its scope (un-sharing it stays theirs); managers always do.
			if (row.shared && !unsharing && !manage && !share) return noPermission();
			if (scope.project && scope.project.archivedAt !== null)
				return archivedError();
			if (sharing) {
				const full = roomFor(row.workspaceId, row.projectId, true, null);
				if (full) return full;
			}
			if (unsharing && row.ownerId !== null) {
				const full = roomFor(
					row.workspaceId,
					row.projectId,
					false,
					row.ownerId,
				);
				if (full) return full;
			}
			row.name = data.name ?? row.name;
			row.shared = data.shared ?? row.shared;
			if (data.config) row.config = data.config;
			row.updatedAt = Date.now();
			return HttpResponse.json(toDto(row, manage, share, scope.project));
		}),

		http.delete(`${BASE}/views/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			const user = userId();
			if (!user) return h.unauth();
			const row = db.views.find((v) => v.id === params.id);
			if (!row) return notFound();
			const scope = scopeOf(row.workspaceId, row.projectId, notFound);
			if ("reply" in scope) return notFound();
			const isOwner = row.ownerId !== null && row.ownerId === user;
			if (!row.shared && !isOwner) return notFound();
			const bad = h.failure("DELETE", `/views/${row.id}`);
			if (bad) return bad;
			if (
				row.shared &&
				!isOwner &&
				!canManageShared(row.workspaceId, scope.project)
			)
				return noPermission();
			db.views = db.views.filter((v) => v.id !== row.id);
			return new HttpResponse(null, { status: 204 });
		}),
	];
}
