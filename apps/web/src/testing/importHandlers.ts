import {
	IMPORT_LIST_MAX,
	IMPORT_MAX_BYTES,
	type ImportJobDTO,
	type ImportPreview,
	type ImportResult,
	ImportSource,
	StartImportInput,
	type WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import { makeProject, makeStatuses } from "./fixtures";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";
/** The server's `limits.upload`: 60 uploads an hour per person (attachments and imports share it). */
const UPLOADS_PER_HOUR = 60;
const ACTIVE = ["queued", "running"];
const OPEN = ["uploaded", "ready", "queued", "running"];

/** An import as the fake server keeps it (the DTO does not name its workspace). */
export interface FakeImportJob extends ImportJobDTO {
	workspaceId: string;
}

/** A Jira file with one project, three statuses and two people (Ana's email matches a member). */
export const makeFakePreview = (
	over: Partial<ImportPreview> = {},
): ImportPreview => ({
	projects: [{ externalId: "10000", name: "Web", key: "WEB", taskCount: 120 }],
	statuses: [
		{
			projectExternalId: "10000",
			externalId: "To Do",
			name: "To Do",
			category: "unstarted",
		},
		{
			projectExternalId: "10000",
			externalId: "In Progress",
			name: "In Progress",
			category: "started",
		},
		{
			projectExternalId: "10000",
			externalId: "Done",
			name: "Done",
			category: "done",
		},
	],
	people: [
		{
			externalId: "acc-ana",
			name: "Ana García",
			email: "ana@example.com",
			memberId: "u1",
		},
		{
			externalId: "acc-zoe",
			name: "Zoe Park",
			email: null,
			memberId: null,
		},
	],
	warnings: [],
	...over,
});

export const makeFakeImport = (
	over: Partial<FakeImportJob> = {},
): FakeImportJob => ({
	id: "imp1",
	workspaceId: "w1",
	source: "jira",
	state: "ready",
	fileName: "jira.csv",
	total: 120,
	done: 0,
	preview: makeFakePreview(),
	result: null,
	error: null,
	createdBy: "u1",
	createdAt: 1_700_000_000_000,
	finishedAt: null,
	...over,
});

const dto = ({ workspaceId: _w, ...job }: FakeImportJob): ImportJobDTO => job;

export interface ImportHandlerHelpers {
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
	me(): { id: string } | null;
	unauth(): Response;
	forbidden(): Response;
	roleIn(wsId: string): string | undefined;
	ws(ref: string | readonly string[] | undefined): WorkspaceDTO | undefined;
}

/** The server's `freeKey`: `GEN` → `GEN2`, `GEN2` → `GEN3`… within 10 characters. */
function freeKey(preferred: string, taken: ReadonlySet<string>): string {
	if (!taken.has(preferred)) return preferred;
	const base = preferred.replace(/[0-9]+$/, "") || preferred;
	for (let n = 2; ; n++) {
		const suffix = String(n);
		const candidate = base.slice(0, 10 - suffix.length) + suffix;
		if (!taken.has(candidate)) return candidate;
	}
}

/**
 * The fake of `apps/server/src/http/routes/imports.ts` (and `core/services/imports.ts`): admins
 * of the workspace with a session only (a member or guest gets 403, an outsider 404). The
 * upload answers `uploaded`; the server's runner (reading the file, writing the pieces) is not
 * faked: tests move `db.imports` along and push the live `import` event.
 */
export function importHandlers(db: FakeDb, h: ImportHandlerHelpers) {
	const { err } = h;
	const notFound = () =>
		err(404, "not_found", "No encontramos esa importación");
	const busy = () =>
		err(
			409,
			"conflict",
			"Ya hay una importación en curso en este espacio; espera a que termine o cancélala",
		);
	const hasActive = (wsId: string) =>
		db.imports.some((j) => j.workspaceId === wsId && ACTIVE.includes(j.state));
	/** `assertCanImport`: 401, 404 for an outsider, 403 for a member or guest. */
	const managedWorkspace = (
		ref: string | readonly string[] | undefined,
	): { ws: WorkspaceDTO } | { reply: Response } => {
		if (!h.me()) return { reply: h.unauth() };
		const ws = h.ws(ref);
		const role = ws ? h.roleIn(ws.id) : undefined;
		if (!ws || !role)
			return {
				reply: err(404, "not_found", "No encontramos ese espacio de trabajo"),
			};
		if (role !== "admin") return { reply: h.forbidden() };
		return { ws };
	};
	/** `loadManaged`: an outsider learns nothing, as for an import that does not exist. */
	const managed = (
		id: string | readonly string[] | undefined,
	): { job: FakeImportJob } | { reply: Response } => {
		if (!h.me()) return { reply: h.unauth() };
		const job = db.imports.find((j) => j.id === id);
		const role = job ? h.roleIn(job.workspaceId) : undefined;
		if (!job || !role) return { reply: notFound() };
		if (role !== "admin") return { reply: h.forbidden() };
		return { job };
	};
	/** `assignableMembers`: enabled, and not a guest unless an installation admin. */
	const assignable = (wsId: string, userId: string) =>
		(db.members[wsId] ?? []).some(
			(m) =>
				m.user.id === userId &&
				!m.user.disabled &&
				(m.role !== "guest" || m.user.isInstanceAdmin),
		);
	const takenKeys = (wsId: string) =>
		new Set([
			...db.projects.filter((p) => p.workspaceId === wsId).map((p) => p.key),
			...Object.entries(db.oldKeys)
				.filter(([, pid]) =>
					db.projects.some((p) => p.id === pid && p.workspaceId === wsId),
				)
				.map(([key]) => key),
		]);

	return [
		http.post(`${BASE}/workspaces/:ws/imports`, async ({ request, params }) => {
			const g = managedWorkspace(params.ws);
			if ("reply" in g) return g.reply;
			// The server's order: access (above), the uploads in flight, the hourly quota, the
			// source, an active import, then the body (413 over 25 MB, 422 when empty).
			const bad = h.failure("POST", `/workspaces/${g.ws.id}/imports`);
			if (bad) return bad;
			if (db.uploadHits >= UPLOADS_PER_HOUR)
				return err(
					429,
					"rate_limited",
					"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					{ retryAfterSeconds: 3600 },
				);
			db.uploadHits++;
			const url = new URL(request.url);
			const source = ImportSource.safeParse(url.searchParams.get("source"));
			const data = await request.arrayBuffer();
			db.calls.push({
				method: "POST",
				path: `/workspaces/${g.ws.id}/imports`,
				body: {
					source: url.searchParams.get("source"),
					name: url.searchParams.get("name"),
					size: data.byteLength,
				},
			});
			if (!source.success)
				return err(422, "validation", "Elige de dónde viene el archivo", {
					field: "source",
					valid: ImportSource.options,
				});
			if (hasActive(g.ws.id)) return busy();
			if (data.byteLength > IMPORT_MAX_BYTES)
				return err(413, "too_large", "El archivo supera el máximo de 25 MB", {
					field: "file",
					max: IMPORT_MAX_BYTES,
				});
			if (data.byteLength === 0)
				return err(422, "validation", "El archivo está vacío", {
					field: "file",
				});
			const now = Date.now();
			// An upload or review nobody started is replaced by this one.
			for (const j of db.imports)
				if (
					j.workspaceId === g.ws.id &&
					(j.state === "uploaded" || j.state === "ready")
				) {
					j.state = "cancelled";
					j.finishedAt = now;
				}
			const job = makeFakeImport({
				id: `imp${db.nextId++}`,
				workspaceId: g.ws.id,
				source: source.data,
				state: "uploaded",
				fileName: url.searchParams.get("name") || "importación",
				total: 0,
				preview: null,
				createdBy: h.me()?.id ?? null,
				createdAt: now,
			});
			db.imports.push(job);
			return HttpResponse.json(dto(job), { status: 201 });
		}),

		http.get(`${BASE}/workspaces/:ws/imports`, ({ params }) => {
			const g = managedWorkspace(params.ws);
			if ("reply" in g) return g.reply;
			db.reads.push(`/workspaces/${g.ws.id}/imports`);
			return HttpResponse.json(
				db.imports
					.filter((j) => j.workspaceId === g.ws.id)
					.sort((a, b) =>
						a.createdAt !== b.createdAt
							? b.createdAt - a.createdAt
							: a.id < b.id
								? 1
								: -1,
					)
					.slice(0, IMPORT_LIST_MAX)
					.map(dto),
			);
		}),

		http.get(`${BASE}/imports/:id`, ({ params }) => {
			const g = managed(params.id);
			if ("reply" in g) return g.reply;
			db.reads.push(`/imports/${g.job.id}`);
			return HttpResponse.json(dto(g.job));
		}),

		http.post(`${BASE}/imports/:id/start`, async ({ request, params }) => {
			const body = await h.rec("POST", request);
			const g = managed(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("POST", `/imports/${g.job.id}/start`);
			if (bad) return bad;
			const parsed = StartImportInput.safeParse(body);
			if (!parsed.success) {
				const field = parsed.error.issues[0]?.path.map(String).join(".") ?? "";
				return err(
					422,
					"validation",
					`Valor no válido${field ? ` en «${field}»` : ""}`,
					{ field },
				);
			}
			const job = g.job;
			const input = parsed.data;
			if (job.state !== "ready")
				return err(409, "conflict", "Esta importación ya no se puede empezar");
			if (hasActive(job.workspaceId)) return busy();
			const preview = job.preview;
			if (!preview)
				return err(409, "conflict", "Esta importación no está lista");
			const known = new Map(preview.projects.map((p) => [p.externalId, p]));
			const seen = new Set<string>();
			for (const p of input.projects) {
				if (!known.has(p.externalId) || seen.has(p.externalId))
					return err(422, "validation", "Ese proyecto no está en el archivo", {
						field: "projects",
						value: p.externalId,
					});
				seen.add(p.externalId);
			}
			const keys = input.projects.map((p) => p.key);
			const repeated = keys.find((k, i) => keys.indexOf(k) !== i);
			if (repeated !== undefined)
				return err(
					422,
					"validation",
					`La clave ${repeated} está repetida: cada proyecto necesita la suya`,
					{ field: "key", value: repeated },
				);
			const taken = takenKeys(job.workspaceId);
			for (const key of keys)
				if (taken.has(key))
					return err(409, "conflict", "Esa clave ya está en uso", {
						field: "key",
						value: key,
						suggestion: freeKey(key, new Set([...taken, ...keys])),
					});
			const people = new Set(preview.people.map((p) => p.externalId));
			for (const p of input.people)
				if (
					!people.has(p.externalId) ||
					(p.memberId !== null && !assignable(job.workspaceId, p.memberId))
				)
					return err(
						422,
						"validation",
						"Esa persona no puede recibir tareas en este espacio",
						{ field: "people", value: p.externalId },
					);
			for (const s of input.statuses)
				if (
					!preview.statuses.some(
						(x) =>
							x.projectExternalId === s.projectExternalId &&
							x.externalId === s.externalId,
					)
				)
					return err(422, "validation", "Ese estado no está en el archivo", {
						field: "statuses",
						value: s.externalId,
					});
			const result: ImportResult = {
				projects: [],
				created: 0,
				comments: 0,
				skipped: [],
			};
			let total = 0;
			const now = Date.now();
			for (const target of input.projects) {
				total += known.get(target.externalId)?.taskCount ?? 0;
				const project = makeProject({
					id: `p${db.nextId++}`,
					workspaceId: job.workspaceId,
					key: target.key,
					name: target.name,
					color: "green",
					icon: "box",
					description: "",
					createdAt: now,
				});
				db.projects.push(project);
				db.statuses.push(...makeStatuses(project.id));
				result.projects.push({
					id: project.id,
					key: project.key,
					name: project.name,
				});
			}
			job.state = "queued";
			job.result = result;
			job.total = total;
			job.done = 0;
			return HttpResponse.json(dto(job));
		}),

		http.post(`${BASE}/imports/:id/cancel`, async ({ request, params }) => {
			await h.rec("POST", request);
			const g = managed(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("POST", `/imports/${g.job.id}/cancel`);
			if (bad) return bad;
			if (!OPEN.includes(g.job.state))
				return err(409, "conflict", "Esta importación ya terminó");
			g.job.state = "cancelled";
			g.job.finishedAt = Date.now();
			return HttpResponse.json(dto(g.job));
		}),
	];
}
