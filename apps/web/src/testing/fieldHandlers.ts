import {
	CalendarDate,
	CreateCustomFieldInput,
	type CustomFieldDTO,
	FIELD_NUMBER_ABS_MAX,
	FIELD_TEXT_MAX,
	type FieldValue,
	generateKeyBetween,
	MAX_CUSTOM_FIELDS,
	MAX_FIELD_OPTIONS,
	MoveCustomFieldInput,
	type ProjectDTO,
	UpdateCustomFieldInput,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";
import type { TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";
const plain = (s: string) =>
	s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** The fields of a project in order. */
export const fieldsOfProject = (db: FakeDb, projectId: string) =>
	db.customFields
		.filter((f) => f.projectId === projectId)
		.sort((a, b) => (a.position < b.position ? -1 : 1));

/** The values a task has (the server serves only those with a value). */
export const valuesOfTask = (db: FakeDb, taskId: string) =>
	Object.fromEntries(
		Object.entries(db.fieldValues[taskId] ?? {}).filter(
			([fieldId, v]) =>
				v !== null && db.customFields.some((f) => f.id === fieldId),
		),
	) as Record<string, Exclude<FieldValue, null>>;

/**
 * The server's `planFieldValues`: same order of checks and messages. Returns the normalized values
 * or the error answer; writes nothing.
 */
export function planFieldValues(
	db: FakeDb,
	h: Pick<TaskHandlerHelpers, "err" | "roleIn">,
	project: ProjectDTO,
	values: unknown,
): { reply: Response } | { values: [fieldId: string, value: FieldValue][] } {
	const fail = (key: string, message: string, extra: object = {}) => ({
		reply: h.err(422, "validation", message, { field: key, ...extra }),
	});
	if (typeof values !== "object" || values === null || Array.isArray(values))
		return fail("fields", "Valor no válido en «fields»");
	const entries = Object.entries(values as Record<string, unknown>);
	if (entries.length > 20) return fail("fields", "At most 20 fields per call");
	const out: [string, FieldValue][] = [];
	for (const [id, raw] of entries) {
		const key = `fields.${id}`;
		const def = db.customFields.find((f) => f.id === id);
		if (!def || def.projectId !== project.id)
			return fail(key, "Ese campo no pertenece a este proyecto", {
				valid: fieldsOfProject(db, project.id).map((f) => ({
					id: f.id,
					name: f.name,
				})),
			});
		let value = raw as FieldValue;
		if (value !== null) {
			switch (def.kind) {
				case "text": {
					if (typeof value !== "string")
						return fail(key, "Este campo es de texto");
					const text = value.trim();
					if (text.length > FIELD_TEXT_MAX)
						return fail(
							key,
							`El texto admite como máximo ${FIELD_TEXT_MAX} caracteres`,
						);
					value = text === "" ? null : text;
					break;
				}
				case "number":
					if (
						typeof value !== "number" ||
						!Number.isFinite(value) ||
						Math.abs(value) > FIELD_NUMBER_ABS_MAX
					)
						return fail(
							key,
							"Este campo es un número finito (hasta 1e12 en valor absoluto)",
						);
					break;
				case "date":
					if (
						typeof value !== "string" ||
						!CalendarDate.safeParse(value).success
					)
						return fail(key, "Este campo es una fecha real AAAA-MM-DD");
					break;
				case "select":
					if (
						typeof value !== "string" ||
						!def.options.some((o) => o.id === value)
					)
						return fail(key, "Esa opción no pertenece a este campo", {
							valid: def.options.map((o) => ({ id: o.id, name: o.name })),
						});
					break;
				case "person": {
					if (typeof value !== "string")
						return fail(key, "Este campo es una persona (su id)");
					const member = (db.members[project.workspaceId] ?? []).find(
						(m) => m.user.id === value,
					);
					if (!member || member.role === "guest" || member.user.disabled)
						return fail(key, "Esa persona no puede ser asignada");
					break;
				}
			}
		}
		out.push([id, value]);
	}
	return { values: out };
}

/** Writes planned values (null clears). */
export function writeFieldValues(
	db: FakeDb,
	taskId: string,
	values: [string, FieldValue][],
) {
	const current = { ...(db.fieldValues[taskId] ?? {}) };
	for (const [id, value] of values) {
		if (value === null) delete current[id];
		else current[id] = value;
	}
	db.fieldValues[taskId] = current;
}

export function fieldHandlers(db: FakeDb, h: TaskHandlerHelpers) {
	const { err } = h;
	const notFoundProject = () =>
		err(404, "not_found", "No encontramos ese proyecto");
	const notFoundField = () => err(404, "not_found", "No encontramos ese campo");
	const invalid = (field: string, message: string, extra: object = {}) =>
		err(422, "validation", message, { field, ...extra });
	const conflict = (message: string, field: string) =>
		err(409, "conflict", message, { field });

	/** The project for someone who manages it: 404 unseen, 403 read-only, 409 archived. */
	const manageable = (
		project: ProjectDTO | undefined,
	): { reply: Response } | { project: ProjectDTO } => {
		if (!project || !h.canRead(project)) return { reply: notFoundProject() };
		if (!h.canManage(project)) return { reply: h.forbidden() };
		if (project.archivedAt !== null)
			return { reply: err(409, "conflict", "El proyecto está archivado") };
		return { project };
	};
	const ofField = (
		fieldId: string | readonly string[] | undefined,
	): { reply: Response } | { field: CustomFieldDTO; project: ProjectDTO } => {
		const field = db.customFields.find((f) => f.id === fieldId);
		const project = field && db.projects.find((p) => p.id === field.projectId);
		if (!field || !project || !h.canRead(project))
			return { reply: notFoundField() };
		const found = manageable(project);
		if ("reply" in found) return found;
		return { field, project: found.project };
	};
	const parseBody = <T>(
		schema: {
			safeParse(v: unknown): {
				success: boolean;
				data?: T;
				error?: { issues: { path: PropertyKey[]; message: string }[] };
			};
		},
		body: unknown,
	): { data: T } | { reply: Response } => {
		const result = schema.safeParse(body);
		if (result.success) return { data: result.data as T };
		const issue = result.error?.issues[0];
		const field = (issue?.path ?? []).map(String).join(".");
		return {
			reply: invalid(
				field,
				`Valor no válido en «${field}»: ${issue?.message ?? ""}`,
			),
		};
	};
	const duplicateName = (names: string[]) => {
		const seen = new Set<string>();
		for (const n of names) {
			if (seen.has(plain(n))) return true;
			seen.add(plain(n));
		}
		return false;
	};

	return [
		http.get(`${BASE}/projects/:id/fields`, ({ params }) => {
			if (!h.me()) return h.unauth();
			const project = db.projects.find((p) => p.id === params.id);
			if (!project || !h.canRead(project)) return notFoundProject();
			db.reads.push(`/projects/${project.id}/fields`);
			const broken = h.failure("GET", `/projects/${project.id}/fields`);
			if (broken) return broken;
			return HttpResponse.json(fieldsOfProject(db, project.id));
		}),

		http.post(`${BASE}/projects/:id/fields`, async ({ request, params }) => {
			const body = await h.rec("POST", request);
			if (!h.me()) return h.unauth();
			const parsed = parseBody<CreateCustomFieldInput>(
				CreateCustomFieldInput,
				body,
			);
			if ("reply" in parsed) return parsed.reply;
			const found = manageable(db.projects.find((p) => p.id === params.id));
			if ("reply" in found) return found.reply;
			const bad = h.failure("POST", `/projects/${found.project.id}/fields`);
			if (bad) return bad;
			const input = parsed.data;
			if (input.options !== undefined && input.kind !== "select")
				return invalid(
					"options",
					"Solo los campos de selección tienen opciones",
				);
			const existing = fieldsOfProject(db, found.project.id);
			if (existing.length >= MAX_CUSTOM_FIELDS)
				return err(
					422,
					"validation",
					`Un proyecto admite como máximo ${MAX_CUSTOM_FIELDS} campos personalizados`,
					{ limit: MAX_CUSTOM_FIELDS },
				);
			if (existing.some((f) => plain(f.name) === plain(input.name)))
				return conflict("Ya existe un campo con ese nombre", "name");
			const options = input.options ?? [];
			if (duplicateName(options.map((o) => o.name)))
				return conflict("Ya existe una opción con ese nombre", "options");
			let last: string | null = null;
			const field: CustomFieldDTO = {
				id: h.id("f"),
				projectId: found.project.id,
				name: input.name,
				kind: input.kind,
				position: generateKeyBetween(existing.at(-1)?.position ?? null, null),
				options: options.map((o) => {
					last = generateKeyBetween(last, null);
					return { id: h.id("o"), name: o.name, color: o.color ?? "gray" };
				}),
			};
			db.customFields.push(field);
			return HttpResponse.json(field, { status: 201 });
		}),

		http.patch(`${BASE}/fields/:id`, async ({ request, params }) => {
			const body = await h.rec("PATCH", request);
			if (!h.me()) return h.unauth();
			const parsed = parseBody<UpdateCustomFieldInput>(
				UpdateCustomFieldInput,
				body,
			);
			if ("reply" in parsed) return parsed.reply;
			const found = ofField(params.id);
			if ("reply" in found) return found.reply;
			const { field } = found;
			const bad = h.failure("PATCH", `/fields/${field.id}`);
			if (bad) return bad;
			const input = parsed.data;
			const touchesOptions =
				input.addOptions !== undefined ||
				input.updateOptions !== undefined ||
				input.removeOptionIds !== undefined;
			if (touchesOptions && field.kind !== "select")
				return invalid(
					"addOptions",
					"Solo los campos de selección tienen opciones",
				);
			if (
				input.name !== undefined &&
				db.customFields.some(
					(f) =>
						f.projectId === field.projectId &&
						f.id !== field.id &&
						plain(f.name) === plain(input.name as string),
				)
			)
				return conflict("Ya existe un campo con ese nombre", "name");
			if (touchesOptions) {
				const known = new Set(field.options.map((o) => o.id));
				for (const [name, id] of [
					...(input.updateOptions ?? []).map(
						(u) => ["updateOptions", u.id] as const,
					),
					...(input.removeOptionIds ?? []).map(
						(i) => ["removeOptionIds", i] as const,
					),
				])
					if (!known.has(id))
						return invalid(name, "Esa opción no pertenece a este campo", {
							invalid: id,
						});
				const removed = new Set(input.removeOptionIds ?? []);
				const renamed = new Map(
					(input.updateOptions ?? []).flatMap((u) =>
						u.name !== undefined ? [[u.id, u.name] as const] : [],
					),
				);
				const finalNames = [
					...field.options
						.filter((o) => !removed.has(o.id))
						.map((o) => renamed.get(o.id) ?? o.name),
					...(input.addOptions ?? []).map((o) => o.name),
				];
				if (finalNames.length > MAX_FIELD_OPTIONS)
					return invalid(
						"addOptions",
						`Un campo admite como máximo ${MAX_FIELD_OPTIONS} opciones`,
						{ limit: MAX_FIELD_OPTIONS },
					);
				if (duplicateName(finalNames))
					return conflict("Ya existe una opción con ese nombre", "addOptions");
				for (const u of input.updateOptions ?? []) {
					const option = field.options.find((o) => o.id === u.id);
					if (option) {
						if (u.name !== undefined) option.name = u.name;
						if (u.color !== undefined) option.color = u.color;
					}
				}
				field.options = field.options.filter((o) => !removed.has(o.id));
				for (const values of Object.values(db.fieldValues))
					if (
						typeof values[field.id] === "string" &&
						removed.has(values[field.id] as string)
					)
						delete values[field.id];
				for (const o of input.addOptions ?? [])
					field.options.push({
						id: h.id("o"),
						name: o.name,
						color: o.color ?? "gray",
					});
			}
			if (input.name !== undefined) field.name = input.name;
			return HttpResponse.json(field);
		}),

		http.post(`${BASE}/fields/:id/move`, async ({ request, params }) => {
			const body = await h.rec("POST", request);
			if (!h.me()) return h.unauth();
			const parsed = parseBody<MoveCustomFieldInput>(
				MoveCustomFieldInput,
				body,
			);
			if ("reply" in parsed) return parsed.reply;
			const found = ofField(params.id);
			if ("reply" in found) return found.reply;
			const { field } = found;
			const bad = h.failure("POST", `/fields/${field.id}/move`);
			if (bad) return bad;
			const others = fieldsOfProject(db, field.projectId).filter(
				(f) => f.id !== field.id,
			);
			let index = -1;
			if (parsed.data.afterFieldId !== null) {
				if (parsed.data.afterFieldId === field.id)
					return HttpResponse.json(field);
				index = others.findIndex((f) => f.id === parsed.data.afterFieldId);
				if (index < 0)
					return invalid(
						"afterFieldId",
						"El campo de referencia no pertenece a este proyecto",
					);
			}
			field.position = generateKeyBetween(
				index >= 0 ? (others[index]?.position ?? null) : null,
				others[index + 1]?.position ?? null,
			);
			return HttpResponse.json(field);
		}),

		http.get(`${BASE}/fields/:id/usage`, ({ params, request }) => {
			if (!h.me()) return h.unauth();
			const found = ofField(params.id);
			if ("reply" in found) return found.reply;
			const option = new URL(request.url).searchParams.get("option");
			db.reads.push(`/fields/${found.field.id}/usage`);
			const live = new Set(db.tasks.map((t) => t.id));
			const count = Object.entries(db.fieldValues).filter(
				([taskId, values]) =>
					live.has(taskId) &&
					values[found.field.id] !== undefined &&
					(!option || values[found.field.id] === option),
			).length;
			return HttpResponse.json({ count });
		}),

		http.delete(`${BASE}/fields/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			if (!h.me()) return h.unauth();
			const found = ofField(params.id);
			if ("reply" in found) return found.reply;
			const bad = h.failure("DELETE", `/fields/${found.field.id}`);
			if (bad) return bad;
			db.customFields = db.customFields.filter((f) => f.id !== found.field.id);
			for (const values of Object.values(db.fieldValues))
				delete values[found.field.id];
			return new HttpResponse(null, { status: 204 });
		}),
	];
}
