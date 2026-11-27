import {
	type ProjectDTO,
	PUBLIC_COLUMN_MAX,
	PUBLIC_LINK_TOKEN,
	type PublicBoardDTO,
	type PublicLinkDTO,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";

/** A project's public link as the server's `public_links` row keeps it (the fake keeps the token itself). */
export interface FakePublicLink {
	id: string;
	projectId: string;
	token: string;
	createdAt: number;
	/** Who made it; null once that account is gone. */
	createdBy: string | null;
	revokedAt: number | null;
	/** The database came back without its `secret.key`: live, but its address cannot be shown. */
	unreadable?: boolean;
}

/** The server's per-IP limits of the public board (one visitor in the fake). */
const MISSES_PER_WINDOW = 30;
const READS_PER_WINDOW = 600;
const WINDOW_SECONDS = 15 * 60;

/** Every answer of `/api/v1/public/*`, as the server's middleware sets them. */
const PUBLIC_HEADERS = {
	"x-robots-tag": "noindex, nofollow",
	"cache-control": "no-store",
	"referrer-policy": "no-referrer",
};

/** A token as the server makes them (32 random bytes, base64url), made at run time: none is ever committed. */
export function makePublicToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

export interface PublicHandlerHelpers {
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
	me(): unknown;
	unauth(): Response;
	forbidden(): Response;
	canRead(project: ProjectDTO): boolean;
	/** The server's `project.share`: a workspace admin (or the installation's), or a module's policy. */
	canShare(project: ProjectDTO): boolean;
	id(prefix: string): string;
}

/**
 * `GET|POST|DELETE /projects/:id/public-link` (session, `project.share`: 404 for whoever cannot
 * read the project, 403 for whoever reads it without the action, 409 to create on an archived
 * project) and `GET /public/boards/:token` (no session: every link that opens nothing gets the 404
 * of a missing route, byte for byte; 30 misses and 600 reads per window, then 429).
 *
 * Test hook: `failures["GET /public/boards"]` answers that error to the board (the path without
 * the token, so no test has to name one). `db.reads` notes each board request as
 * `/public/boards/[token]`, never with its token.
 */
export function publicHandlers(db: FakeDb, h: PublicHandlerHelpers) {
	const live = (projectId: string) =>
		db.publicLinks.find((l) => l.projectId === projectId && !l.revokedAt);
	const dto = (link: FakePublicLink): PublicLinkDTO => {
		const user = db.users.find((u) => u.id === link.createdBy);
		return {
			url: link.unreadable
				? null
				: `${window.location.origin}/public/${link.token}`,
			createdAt: link.createdAt,
			createdBy: user ? { name: user.name } : null,
		};
	};
	/** The project for a manager of its link, or the server's answer (404, 403, then 409). */
	const shareable = (
		projectId: unknown,
		opts: { allowArchived: boolean },
	): { project: ProjectDTO } | { reply: Response } => {
		const project = db.projects.find((p) => p.id === projectId);
		if (!project || !h.canRead(project))
			return { reply: h.err(404, "not_found", "No encontramos ese proyecto") };
		if (!h.canShare(project)) return { reply: h.forbidden() };
		if (project.archivedAt !== null && !opts.allowArchived)
			return { reply: h.err(409, "conflict", "El proyecto está archivado") };
		return { project };
	};
	const revoke = (projectId: string) => {
		for (const link of db.publicLinks)
			if (link.projectId === projectId && !link.revokedAt)
				link.revokedAt = Date.now();
	};
	const routeNotFound = () =>
		HttpResponse.json(
			{ error: { code: "not_found", message: "Ruta no encontrada" } },
			{ status: 404, headers: PUBLIC_HEADERS },
		);
	const limited = (count: number, limit: number) =>
		count >= limit
			? HttpResponse.json(
					{
						error: {
							code: "rate_limited",
							message:
								"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
							details: { retryAfterSeconds: WINDOW_SECONDS },
						},
					},
					{
						status: 429,
						headers: { ...PUBLIC_HEADERS, "retry-after": `${WINDOW_SECONDS}` },
					},
				)
			: null;

	/** The board as the server reads it: statuses in order, 200 cards each by rank, the total. */
	const board = (project: ProjectDTO): PublicBoardDTO => ({
		project: {
			name: project.name,
			key: project.key,
			color: project.color,
			icon: project.icon,
		},
		columns: db.statuses
			.filter((s) => s.projectId === project.id)
			.sort((a, b) => (a.position < b.position ? -1 : 1))
			.map((status) => {
				const tasks = db.tasks
					.filter((t) => t.statusId === status.id)
					.sort((a, b) => (a.rank < b.rank ? -1 : 1));
				return {
					name: status.name,
					category: status.category,
					color: status.color,
					total: tasks.length,
					cards: tasks.slice(0, PUBLIC_COLUMN_MAX).map((t) => ({
						ref: t.ref,
						title: t.title,
						type: t.type,
						priority: t.priority,
						dueDate: t.dueDate,
						labels: t.labelIds.flatMap((id) => {
							const label = db.labels.find((l) => l.id === id);
							return label ? [{ name: label.name, color: label.color }] : [];
						}),
						subtasks: t.subtasks,
					})),
				};
			}),
		generatedAt: Date.now(),
	});

	return [
		http.get(`${BASE}/projects/:id/public-link`, ({ params }) => {
			if (!h.me()) return h.unauth();
			const found = shareable(params.id, { allowArchived: true });
			if ("reply" in found) return found.reply;
			db.reads.push(`/projects/${found.project.id}/public-link`);
			const bad = h.failure("GET", `/projects/${found.project.id}/public-link`);
			if (bad) return bad;
			const link = live(found.project.id);
			return HttpResponse.json({ link: link ? dto(link) : null });
		}),
		http.post(
			`${BASE}/projects/:id/public-link`,
			async ({ request, params }) => {
				await h.rec("POST", request);
				if (!h.me()) return h.unauth();
				const found = shareable(params.id, { allowArchived: false });
				if ("reply" in found) return found.reply;
				const bad = h.failure(
					"POST",
					`/projects/${found.project.id}/public-link`,
				);
				if (bad) return bad;
				// "Cambiar enlace" too: the live one stops working and another is made.
				revoke(found.project.id);
				const link: FakePublicLink = {
					id: h.id("pl"),
					projectId: found.project.id,
					token: makePublicToken(),
					createdAt: Date.now(),
					createdBy: db.session,
					revokedAt: null,
				};
				db.publicLinks.push(link);
				return HttpResponse.json(dto(link), { status: 201 });
			},
		),
		http.delete(
			`${BASE}/projects/:id/public-link`,
			async ({ request, params }) => {
				await h.rec("DELETE", request);
				if (!h.me()) return h.unauth();
				const found = shareable(params.id, { allowArchived: true });
				if ("reply" in found) return found.reply;
				const bad = h.failure(
					"DELETE",
					`/projects/${found.project.id}/public-link`,
				);
				if (bad) return bad;
				revoke(found.project.id);
				return new HttpResponse(null, { status: 204 });
			},
		),
		http.get(`${BASE}/public/boards/:token`, ({ params }) => {
			// The token is never kept: only that a board was asked for.
			db.reads.push("/public/boards/[token]");
			const bad = h.failure("GET", "/public/boards");
			if (bad) {
				for (const [name, value] of Object.entries(PUBLIC_HEADERS))
					bad.headers.set(name, value);
				return bad;
			}
			const token = String(params.token);
			const link = PUBLIC_LINK_TOKEN.test(token)
				? db.publicLinks.find((l) => l.token === token && !l.revokedAt)
				: undefined;
			const project = link
				? db.projects.find(
						(p) => p.id === link.projectId && p.archivedAt === null,
					)
				: undefined;
			if (!project) {
				const refused = limited(db.publicHits.miss, MISSES_PER_WINDOW);
				if (refused) return refused;
				db.publicHits.miss += 1;
				return routeNotFound();
			}
			const refused = limited(db.publicHits.read, READS_PER_WINDOW);
			if (refused) return refused;
			db.publicHits.read += 1;
			return HttpResponse.json(board(project), { headers: PUBLIC_HEADERS });
		}),
	];
}
