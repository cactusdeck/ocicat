import {
	CreateTemplateInput,
	type FieldValue,
	MAX_TEMPLATES,
	normalizeSearch,
	type ProjectDTO,
	type TemplateBody,
	type TemplateDropped,
	type TemplateDTO,
	UpdateTemplateInput,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import { fieldsOfProject } from "./fieldHandlers";
import type { FakeDb } from "./handlers";
import type { TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";

/** A template as the server stores it: references may have died since, `dropped` is worked out on read. */
export interface FakeTemplate {
	id: string;
	projectId: string;
	name: string;
	body: TemplateBody;
	createdBy: string | null;
	updatedAt: number;
}

/** The fake of the template routes, copied from `apps/server/src/http/routes/templates.ts` and core's `templates.ts`. */
export function templateHandlers(db: FakeDb, h: TaskHandlerHelpers) {
	const { err } = h;
	const notFound = () => err(404, "not_found", "No encontramos esa plantilla");
	const projectNotFound = () =>
		err(404, "not_found", "No encontramos ese proyecto");

	const assignable = (project: ProjectDTO, userId: string) => {
		const member = (db.members[project.workspaceId] ?? []).find(
			(m) => m.user.id === userId,
		);
		return (
			Boolean(member) && member?.role !== "guest" && !member?.user.disabled
		);
	};

	/** The server's `sanitize`: what no longer exists leaves the body and is listed. */
	const toDto = (row: FakeTemplate, project: ProjectDTO): TemplateDTO => {
		const dropped = new Map<string, TemplateDropped>();
		const drop = (kind: TemplateDropped["kind"], id: string) =>
			dropped.set(`${kind}:${id}`, { kind, id });
		const liveLabels = new Set(
			db.labels
				.filter((l) => l.workspaceId === project.workspaceId)
				.map((l) => l.id),
		);
		const labelIds = [...new Set(row.body.labelIds)];
		for (const id of labelIds) if (!liveLabels.has(id)) drop("label", id);
		const assigneeIds = [...new Set(row.body.assigneeIds)];
		for (const id of assigneeIds)
			if (!assignable(project, id)) drop("person", id);
		const defs = fieldsOfProject(db, project.id);
		const fields: Record<string, Exclude<FieldValue, null>> = {};
		for (const [fieldId, value] of Object.entries(row.body.fields)) {
			const def = defs.find((f) => f.id === fieldId);
			if (!def) drop("field", fieldId);
			else if (def.kind === "select") {
				if (def.options.some((o) => o.id === value))
					fields[fieldId] = value as string;
				else drop("option", String(value));
			} else if (def.kind === "person") {
				if (typeof value === "string" && assignable(project, value))
					fields[fieldId] = value;
				else drop("person", String(value));
			} else if (value !== null) fields[fieldId] = value;
		}
		return {
			id: row.id,
			projectId: row.projectId,
			name: row.name,
			body: {
				...row.body,
				labelIds: labelIds.filter((id) => liveLabels.has(id)),
				assigneeIds: assigneeIds.filter((id) => assignable(project, id)),
				fields,
			},
			dropped: [...dropped.values()],
			createdBy: row.createdBy,
			updatedAt: row.updatedAt,
		};
	};

	const invalid = (issues: { path: PropertyKey[]; message: string }[]) => {
		const first = issues[0];
		const field = (first?.path ?? []).map(String).join(".");
		return err(
			422,
			"validation",
			`Valor no válido en «${field}»: ${first?.message ?? ""}`,
			{ field },
		);
	};
	const nameTaken = () =>
		err(409, "conflict", "Ya existe una plantilla con ese nombre", {
			field: "name",
		});
	const nameUsed = (projectId: string, name: string, exceptId?: string) =>
		db.templates.some(
			(t) =>
				t.projectId === projectId &&
				t.id !== exceptId &&
				normalizeSearch(t.name) === normalizeSearch(name),
		);

	/** Reading needs project.read; writing needs project.write (a guest only reads). */
	const find = (
		projectId: string | readonly string[] | undefined,
		write: boolean,
	): { reply: Response } | { project: ProjectDTO } => {
		const project = db.projects.find((p) => p.id === projectId);
		if (!project || !h.canRead(project)) return { reply: projectNotFound() };
		if (write) {
			if (!h.canWrite(project)) return { reply: h.forbidden() };
			if (project.archivedAt !== null)
				return { reply: err(409, "conflict", "El proyecto está archivado") };
		}
		return { project };
	};
	const ofTemplate = (
		id: string | readonly string[] | undefined,
		write: boolean,
	): { reply: Response } | { row: FakeTemplate; project: ProjectDTO } => {
		const row = db.templates.find((t) => t.id === id);
		if (!row) return { reply: notFound() };
		const found = find(row.projectId, write);
		if ("reply" in found)
			return {
				reply: found.reply.status === 404 ? notFound() : found.reply,
			};
		return { row, project: found.project };
	};
	/** The references a body names must exist now (a template is saved only with valid ones). */
	const stale = (project: ProjectDTO, body: TemplateBody) => {
		const clean = toDto(
			{
				id: "",
				projectId: project.id,
				name: "",
				body,
				createdBy: null,
				updatedAt: 0,
			},
			project,
		);
		const first = clean.dropped[0];
		if (!first) return null;
		const field =
			first.kind === "label"
				? "body.labelIds"
				: first.kind === "person"
					? "body.assigneeIds"
					: "body.fields";
		return err(
			422,
			"validation",
			"The template names something that no longer exists",
			{
				field,
			},
		);
	};

	return [
		http.get(`${BASE}/projects/:id/templates`, ({ params }) => {
			if (!h.me()) return h.unauth();
			const found = find(params.id, false);
			if ("reply" in found) return found.reply;
			db.reads.push(`/projects/${found.project.id}/templates`);
			const bad = h.failure("GET", `/projects/${found.project.id}/templates`);
			if (bad) return bad;
			return HttpResponse.json(
				db.templates
					.filter((t) => t.projectId === found.project.id)
					.sort(
						(a, b) =>
							normalizeSearch(a.name).localeCompare(normalizeSearch(b.name)) ||
							a.id.localeCompare(b.id),
					)
					.map((t) => toDto(t, found.project)),
			);
		}),

		http.post(`${BASE}/projects/:id/templates`, async ({ request, params }) => {
			const body = await h.rec("POST", request);
			if (!h.me()) return h.unauth();
			const found = find(params.id, true);
			if ("reply" in found) return found.reply;
			const bad = h.failure("POST", `/projects/${found.project.id}/templates`);
			if (bad) return bad;
			const parsed = CreateTemplateInput.safeParse(body);
			if (!parsed.success) return invalid(parsed.error.issues);
			const data = parsed.data;
			if (
				db.templates.filter((t) => t.projectId === found.project.id).length >=
				MAX_TEMPLATES
			)
				return err(
					422,
					"validation",
					`Un proyecto admite como máximo ${MAX_TEMPLATES} plantillas`,
					{ limit: MAX_TEMPLATES },
				);
			if (nameUsed(found.project.id, data.name)) return nameTaken();
			const old = stale(found.project, data.body);
			if (old) return old;
			const row: FakeTemplate = {
				id: h.id("tp"),
				projectId: found.project.id,
				name: data.name,
				body: data.body,
				createdBy: (h.me() as { id: string }).id,
				updatedAt: Date.now(),
			};
			db.templates.push(row);
			return HttpResponse.json(toDto(row, found.project), { status: 201 });
		}),

		http.get(`${BASE}/templates/:id`, ({ params }) => {
			if (!h.me()) return h.unauth();
			const found = ofTemplate(params.id, false);
			if ("reply" in found) return found.reply;
			return HttpResponse.json(toDto(found.row, found.project));
		}),

		http.patch(`${BASE}/templates/:id`, async ({ request, params }) => {
			const body = await h.rec("PATCH", request);
			if (!h.me()) return h.unauth();
			const parsed = UpdateTemplateInput.safeParse(body);
			if (!parsed.success) return invalid(parsed.error.issues);
			const found = ofTemplate(params.id, true);
			if ("reply" in found) return found.reply;
			const bad = h.failure("PATCH", `/templates/${found.row.id}`);
			if (bad) return bad;
			const data = parsed.data;
			if (data.name !== undefined) {
				if (nameUsed(found.project.id, data.name, found.row.id))
					return nameTaken();
				found.row.name = data.name;
			}
			if (data.body !== undefined) {
				const old = stale(found.project, data.body);
				if (old) return old;
				found.row.body = data.body;
			}
			found.row.updatedAt = Date.now();
			return HttpResponse.json(toDto(found.row, found.project));
		}),

		http.delete(`${BASE}/templates/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			if (!h.me()) return h.unauth();
			const found = ofTemplate(params.id, true);
			if ("reply" in found) return found.reply;
			const bad = h.failure("DELETE", `/templates/${found.row.id}`);
			if (bad) return bad;
			db.templates = db.templates.filter((t) => t.id !== found.row.id);
			return new HttpResponse(null, { status: 204 });
		}),
	];
}
