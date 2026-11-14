import type {
	AdminUserDTO,
	AdminWorkspaceDTO,
	UserDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { slugify } from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import { makeWorkspace } from "./fixtures";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";
const NO_CONTENT = () => new HttpResponse(null, { status: 204 });
const LAST_ADMIN = "La instalación necesita al menos un administrador";

export interface AdminHandlerHelpers {
	err(
		status: number,
		code: string,
		message: string,
		details?: unknown,
	): Response;
	rec(
		method: string,
		request: Request,
	): Promise<Record<string, unknown> | undefined>;
	failure(method: string, path: string): Response | null;
	me(): UserDTO | null;
	unauth(): Response;
	forbidden(): Response;
	id(prefix: string): string;
	ws(ref: string | readonly string[] | undefined): WorkspaceDTO | undefined;
}

/** The instance-administration routes, in the server's order of checks: session, permission, existence, rules. */
export function adminHandlers(db: FakeDb, h: AdminHandlerHelpers) {
	const activeAdmins = () =>
		db.users.filter(
			(u) => u.kind === "person" && u.isInstanceAdmin && !u.disabled,
		);
	const toAdminUser = (u: UserDTO): AdminUserDTO => ({
		...u,
		hasPassword: db.passwords[u.id] !== undefined,
		createdAt: 1_700_000_000_000,
		lastSeenAt: db.lastSeen[u.id] ?? null,
		workspaceCount: Object.values(db.members).filter((list) =>
			list.some((m) => m.user.id === u.id),
		).length,
	});
	/** Session and permission: the reply to send, or the signed-in instance admin. */
	const gate = (): { reply: Response } | { user: UserDTO } => {
		const user = h.me();
		if (!user) return { reply: h.unauth() };
		if (!user.isInstanceAdmin) return { reply: h.forbidden() };
		return { user };
	};
	const setUser = (id: string, patch: Partial<UserDTO>) => {
		db.users = db.users.map((u) => (u.id === id ? { ...u, ...patch } : u));
		for (const list of Object.values(db.members))
			for (const m of list)
				if (m.user.id === id) m.user = { ...m.user, ...patch };
	};
	const unknownPerson = () =>
		h.err(404, "not_found", "No encontramos a esa persona");

	return [
		http.get(`${BASE}/admin/users`, () => {
			db.reads.push("/admin/users");
			const g = gate();
			if ("reply" in g) return g.reply;
			return (
				h.failure("GET", "/admin/users") ??
				HttpResponse.json(
					[...db.users]
						.sort((a, b) => a.name.localeCompare(b.name))
						.map(toAdminUser),
				)
			);
		}),
		http.put(
			`${BASE}/admin/users/:userId/instance-admin`,
			async ({ request, params }) => {
				const b = (await h.rec("PUT", request)) as {
					isInstanceAdmin: boolean;
				};
				const g = gate();
				if ("reply" in g) return g.reply;
				const bad = h.failure(
					"PUT",
					`/admin/users/${params.userId}/instance-admin`,
				);
				if (bad) return bad;
				const target = db.users.find((u) => u.id === params.userId);
				if (!target) return unknownPerson();
				if (b.isInstanceAdmin && target.kind !== "person")
					return h.err(
						422,
						"validation",
						"Un agente no puede administrar la instalación",
						{ field: "userId" },
					);
				if (b.isInstanceAdmin && target.disabled)
					return h.err(
						422,
						"validation",
						"Una cuenta desactivada no puede administrar la instalación",
						{ field: "userId" },
					);
				if (
					!b.isInstanceAdmin &&
					target.isInstanceAdmin &&
					!target.disabled &&
					activeAdmins().length <= 1
				)
					return h.err(409, "conflict", LAST_ADMIN);
				setUser(target.id, { isInstanceAdmin: b.isInstanceAdmin });
				return HttpResponse.json(
					toAdminUser({ ...target, isInstanceAdmin: b.isInstanceAdmin }),
				);
			},
		),
		...(["disable", "enable"] as const).map((action) =>
			http.post(
				`${BASE}/admin/users/:userId/${action}`,
				async ({ request, params }) => {
					await h.rec("POST", request);
					const g = gate();
					if ("reply" in g) return g.reply;
					const bad = h.failure(
						"POST",
						`/admin/users/${params.userId}/${action}`,
					);
					if (bad) return bad;
					const disabling = action === "disable";
					if (disabling && g.user.id === params.userId)
						return h.err(
							409,
							"conflict",
							"No puedes desactivar tu propia cuenta",
						);
					const target = db.users.find((u) => u.id === params.userId);
					if (!target) return unknownPerson();
					if (
						disabling &&
						target.isInstanceAdmin &&
						!target.disabled &&
						activeAdmins().length <= 1
					)
						return h.err(409, "conflict", LAST_ADMIN);
					setUser(target.id, { disabled: disabling });
					return NO_CONTENT();
				},
			),
		),
		http.post(
			`${BASE}/admin/users/:userId/password-reset`,
			async ({ request, params }) => {
				await h.rec("POST", request);
				const g = gate();
				if ("reply" in g) return g.reply;
				const bad = h.failure(
					"POST",
					`/admin/users/${params.userId}/password-reset`,
				);
				if (bad) return bad;
				const target = db.users.find((u) => u.id === params.userId);
				if (!target) return unknownPerson();
				if (target.id === g.user.id)
					return h.err(
						422,
						"validation",
						"Para cambiar tu propia contraseña usa «Cambiar contraseña»",
						{ field: "userId" },
					);
				if (target.kind !== "person" || target.disabled)
					return h.err(
						422,
						"validation",
						"Solo se puede generar un enlace para una persona activa",
						{ field: "userId" },
					);
				return HttpResponse.json(
					{ url: `http://localhost/reset/tok-${target.id}` },
					{ status: 201 },
				);
			},
		),

		http.get(`${BASE}/admin/workspaces`, () => {
			db.reads.push("/admin/workspaces");
			const g = gate();
			if ("reply" in g) return g.reply;
			const rows: AdminWorkspaceDTO[] = [...db.workspaces]
				.sort((a, b) => a.name.localeCompare(b.name))
				.map((workspace) => {
					const members = db.members[workspace.id] ?? [];
					return {
						workspace,
						memberCount: members.length,
						activeAdminCount: members.filter(
							(m) =>
								m.role === "admin" &&
								m.user.kind === "person" &&
								!m.user.disabled,
						).length,
						projectCount: db.projects.filter(
							(p) => p.workspaceId === workspace.id,
						).length,
					};
				});
			return h.failure("GET", "/admin/workspaces") ?? HttpResponse.json(rows);
		}),
		http.post(
			`${BASE}/admin/workspaces/:ws/claim`,
			async ({ request, params }) => {
				await h.rec("POST", request);
				const g = gate();
				if ("reply" in g) return g.reply;
				const bad = h.failure("POST", `/admin/workspaces/${params.ws}/claim`);
				if (bad) return bad;
				const w = h.ws(params.ws);
				if (!w)
					return h.err(
						404,
						"not_found",
						"No encontramos ese espacio de trabajo",
					);
				const list = db.members[w.id] ?? [];
				const mine = list.find((m) => m.user.id === g.user.id);
				if (mine) mine.role = "admin";
				else
					db.members[w.id] = [
						...list,
						{ user: g.user, role: "admin", teamIds: [], joinedAt: 1 },
					];
				return NO_CONTENT();
			},
		),

		http.post(`${BASE}/workspaces`, async ({ request }) => {
			const b = (await h.rec("POST", request)) as {
				name?: string;
				slug?: string;
			};
			const user = h.me();
			if (!user) return h.unauth();
			// Creating spaces is an installation-level action.
			if (!user.isInstanceAdmin) return h.forbidden();
			const bad = h.failure("POST", "/workspaces");
			if (bad) return bad;
			if (!b.name?.trim())
				return h.err(422, "validation", "El nombre es obligatorio", {
					field: "name",
				});
			const derived = slugify(b.name);
			const slug = b.slug ?? (derived.length >= 2 ? derived : "equipo");
			if (db.workspaces.some((w) => w.slug === slug)) {
				let n = 2;
				while (db.workspaces.some((w) => w.slug === `${slug}-${n}`)) n++;
				return h.err(
					409,
					"conflict",
					"Ya existe un espacio con esa dirección",
					{
						field: "slug",
						suggestion: `${slug}-${n}`,
					},
				);
			}
			const created = makeWorkspace({
				id: h.id("w"),
				slug,
				name: b.name.trim(),
			});
			db.workspaces = [...db.workspaces, created];
			db.members[created.id] = [
				{ user, role: "admin", teamIds: [], joinedAt: 1 },
			];
			return HttpResponse.json(created, { status: 201 });
		}),
	];
}
