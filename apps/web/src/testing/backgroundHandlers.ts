import {
	BOARD_BACKGROUND_MAX_BYTES,
	BOARD_BACKGROUND_TYPES,
	boardBackgroundUrl,
	type ProjectDTO,
	sniffImageType,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";
const PNG_1PX = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

export interface BackgroundHandlerHelpers {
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
	canRead(project: ProjectDTO): boolean;
	/** The server's `project.manage` on a live project: 404, 403 or 409 as the reply, else the project. */
	manageable(
		projectId: string | readonly string[] | undefined,
	): { project: ProjectDTO } | { reply: Response };
	id(prefix: string): string;
	/** The project's details as `GET /workspaces/:ws/projects/:ref` answers them. */
	detail(project: ProjectDTO): Record<string, unknown>;
}

/**
 * `POST|DELETE|GET /projects/:id/background`, in the server's order: session, access (404 for
 * whoever cannot read, 403 for a guest), archived (409), then the bytes (413, then the type by the
 * first bytes, 422). The image is served only to who reads the project.
 */
export function backgroundHandlers(db: FakeDb, h: BackgroundHandlerHelpers) {
	return [
		http.post(
			`${BASE}/projects/:id/background`,
			async ({ request, params }) => {
				if (!h.me()) return h.unauth();
				const found = h.manageable(params.id);
				const data = new Uint8Array(await request.arrayBuffer());
				db.calls.push({
					method: "POST",
					path: `/projects/${String(params.id)}/background`,
					body: { size: data.byteLength },
				});
				if ("reply" in found) return found.reply;
				const project = found.project;
				const bad = h.failure("POST", `/projects/${project.id}/background`);
				if (bad) return bad;
				if (data.byteLength > BOARD_BACKGROUND_MAX_BYTES)
					return h.err(413, "too_large", "La petición es demasiado grande");
				if (data.byteLength === 0)
					return h.err(422, "validation", "El archivo está vacío", {
						field: "file",
					});
				const type = sniffImageType(data);
				if (
					type === null ||
					!(BOARD_BACKGROUND_TYPES as readonly string[]).includes(type)
				)
					return h.err(
						422,
						"validation",
						"El fondo debe ser una imagen PNG, JPEG o WebP",
						{ field: "file", valid: [...BOARD_BACKGROUND_TYPES] },
					);
				db.backgrounds[project.id] = {
					kind: "image",
					url: boardBackgroundUrl(project.id, h.id("img")),
				};
				return HttpResponse.json(h.detail(project), { status: 201 });
			},
		),
		http.delete(
			`${BASE}/projects/:id/background`,
			async ({ request, params }) => {
				await h.rec("DELETE", request);
				if (!h.me()) return h.unauth();
				const found = h.manageable(params.id);
				if ("reply" in found) return found.reply;
				const project = found.project;
				const bad = h.failure("DELETE", `/projects/${project.id}/background`);
				if (bad) return bad;
				delete db.backgrounds[project.id];
				return HttpResponse.json(h.detail(project));
			},
		),
		http.get(`${BASE}/projects/:id/background`, ({ params }) => {
			if (!h.me()) return h.unauth();
			const project = db.projects.find((p) => p.id === params.id);
			const missing = () =>
				h.err(404, "not_found", "No encontramos ese proyecto");
			if (!project || !h.canRead(project)) return missing();
			const background = db.backgrounds[project.id];
			if (background?.kind !== "image")
				return h.err(
					404,
					"not_found",
					"Este proyecto no tiene imagen de fondo",
				);
			return new HttpResponse(PNG_1PX, {
				headers: {
					"content-type": "image/png",
					"cache-control": "private, max-age=86400",
				},
			});
		}),
	];
}
