import {
	CreateMilestoneInput,
	MAX_OPEN_MILESTONES,
	type MilestoneDTO,
	normalizeSearch,
	UpdateMilestoneInput,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import { progressOfTasks } from "./cycleHandlers";
import type { FakeDb } from "./handlers";
import type { TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";

/** A milestone as the server stores it: the progress is worked out on read, for whoever asks. */
export interface FakeMilestone {
	id: string;
	workspaceId: string;
	name: string;
	description: string;
	targetDate: string | null;
	closedAt: number | null;
}

/** The milestones of a workspace as the server lists them: by target date (none last), then name. */
export const milestonesOfWorkspace = (db: FakeDb, workspaceId: string) =>
	db.milestones
		.filter((m) => m.workspaceId === workspaceId)
		.sort((a, b) => {
			const [da, dbb] = [a.targetDate ?? "￿", b.targetDate ?? "￿"];
			if (da !== dbb) return da < dbb ? -1 : 1;
			const [na, nb] = [normalizeSearch(a.name), normalizeSearch(b.name)];
			return na === nb ? (a.id < b.id ? -1 : 1) : na < nb ? -1 : 1;
		});

/** The server's `assertValidMilestone` (same message and `details`); null when `milestoneId` can hold a task of the workspace. */
export function milestoneProblem(
	db: FakeDb,
	workspaceId: string,
	milestoneId: string | null,
) {
	if (milestoneId === null) return null;
	const found = db.milestones.find((m) => m.id === milestoneId);
	if (found && found.workspaceId === workspaceId && found.closedAt === null)
		return null;
	return {
		message: "Ese hito no existe en este espacio o ya está cerrado",
		valid: db.milestones
			.filter((m) => m.workspaceId === workspaceId && m.closedAt === null)
			.sort((a, b) => (a.name < b.name ? -1 : 1))
			.map(({ id, name }) => ({ id, name })),
	};
}

/** The fake of the milestone routes, copied from `apps/server/src/http/routes/milestones.ts` and core's `milestones.ts`. */
export function milestoneHandlers(db: FakeDb, h: TaskHandlerHelpers) {
	const { err } = h;
	const notFound = () => err(404, "not_found", "No encontramos ese hito");
	const invalidIssue = (issues: { path: PropertyKey[]; message: string }[]) => {
		const first = issues[0];
		const field = (first?.path ?? []).map(String).join(".");
		return err(
			422,
			"validation",
			`Valor no válido en «${field}»: ${first?.message ?? ""}`,
			{ field },
		);
	};

	/** Guests and strangers: the same 404 as for an id that does not exist. Reading is for members and admins. */
	const gate = (workspaceId: string) => {
		const role = h.roleIn(workspaceId);
		return role === undefined || role === "guest" ? notFound() : null;
	};

	/** The progress counts only the tasks of projects the caller can read. */
	const toDto = (m: FakeMilestone): MilestoneDTO => {
		const readable = new Set(
			db.projects
				.filter((p) => p.workspaceId === m.workspaceId && h.canRead(p))
				.map((p) => p.id),
		);
		return {
			id: m.id,
			workspaceId: m.workspaceId,
			name: m.name,
			description: m.description,
			targetDate: m.targetDate,
			closedAt: m.closedAt,
			progress: progressOfTasks(
				db,
				db.tasks.filter(
					(t) => t.milestoneId === m.id && readable.has(t.projectId),
				),
			),
		};
	};

	const nameClash = (workspaceId: string, name: string, exceptId?: string) =>
		db.milestones.some(
			(m) =>
				m.workspaceId === workspaceId &&
				m.id !== exceptId &&
				normalizeSearch(m.name) === normalizeSearch(name),
		)
			? err(409, "conflict", "Ya hay un hito con ese nombre", {
					field: "name",
				})
			: null;
	const fullOf = (workspaceId: string, exceptId?: string) =>
		db.milestones.filter(
			(m) =>
				m.workspaceId === workspaceId &&
				m.closedAt === null &&
				m.id !== exceptId,
		).length >= MAX_OPEN_MILESTONES
			? err(
					409,
					"conflict",
					`Un espacio puede tener como máximo ${MAX_OPEN_MILESTONES} hitos abiertos`,
					{ limit: MAX_OPEN_MILESTONES },
				)
			: null;

	return [
		http.get(`${BASE}/workspaces/:ws/milestones`, ({ request, params }) => {
			if (!h.me()) return h.unauth();
			const include = new URL(request.url).searchParams.get("include");
			const w = h.ws(params.ws);
			if (!w || !h.roleIn(w.id))
				return err(404, "not_found", "No encontramos ese espacio de trabajo");
			const closed = gate(w.id);
			if (closed) return closed;
			if (include !== null && include !== "open" && include !== "all")
				return err(422, "validation", "«include» es «open» o «all»", {
					field: "include",
				});
			const bad = h.failure("GET", `/workspaces/${w.id}/milestones`);
			if (bad) return bad;
			db.reads.push(`/workspaces/${w.id}/milestones`);
			return HttpResponse.json(
				milestonesOfWorkspace(db, w.id)
					.filter((m) => include === "all" || m.closedAt === null)
					.map(toDto),
			);
		}),

		http.post(
			`${BASE}/workspaces/:ws/milestones`,
			async ({ request, params }) => {
				const body = await h.rec("POST", request);
				if (!h.me()) return h.unauth();
				const w = h.ws(params.ws);
				if (!w || !h.roleIn(w.id))
					return err(404, "not_found", "No encontramos ese espacio de trabajo");
				const parsed = CreateMilestoneInput.safeParse(body ?? {});
				if (!parsed.success) return invalidIssue(parsed.error.issues);
				const closed = gate(w.id);
				if (closed) return closed;
				const bad = h.failure("POST", `/workspaces/${w.id}/milestones`);
				if (bad) return bad;
				const clash = nameClash(w.id, parsed.data.name);
				if (clash) return clash;
				const full = fullOf(w.id);
				if (full) return full;
				const milestone: FakeMilestone = {
					id: h.id("m"),
					workspaceId: w.id,
					name: parsed.data.name,
					description: parsed.data.description ?? "",
					targetDate: parsed.data.targetDate ?? null,
					closedAt: null,
				};
				db.milestones.push(milestone);
				return HttpResponse.json(toDto(milestone), { status: 201 });
			},
		),

		http.get(`${BASE}/milestones/:id`, ({ params }) => {
			if (!h.me()) return h.unauth();
			const milestone = db.milestones.find((m) => m.id === params.id);
			if (!milestone || gate(milestone.workspaceId)) return notFound();
			return HttpResponse.json(toDto(milestone));
		}),

		http.patch(`${BASE}/milestones/:id`, async ({ request, params }) => {
			const body = await h.rec("PATCH", request);
			if (!h.me()) return h.unauth();
			const parsed = UpdateMilestoneInput.safeParse(body ?? {});
			if (!parsed.success) return invalidIssue(parsed.error.issues);
			const milestone = db.milestones.find((m) => m.id === params.id);
			if (!milestone || gate(milestone.workspaceId)) return notFound();
			const bad = h.failure("PATCH", `/milestones/${milestone.id}`);
			if (bad) return bad;
			const data = parsed.data;
			if (data.name !== undefined) {
				const clash = nameClash(milestone.workspaceId, data.name, milestone.id);
				if (clash) return clash;
				milestone.name = data.name;
			}
			if (data.description !== undefined)
				milestone.description = data.description;
			if (data.targetDate !== undefined) milestone.targetDate = data.targetDate;
			if (data.closed === true && milestone.closedAt === null)
				milestone.closedAt = Date.now();
			if (data.closed === false && milestone.closedAt !== null) {
				const full = fullOf(milestone.workspaceId, milestone.id);
				if (full) return full;
				milestone.closedAt = null;
			}
			return HttpResponse.json(toDto(milestone));
		}),

		http.delete(`${BASE}/milestones/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			if (!h.me()) return h.unauth();
			const milestone = db.milestones.find((m) => m.id === params.id);
			if (!milestone || gate(milestone.workspaceId)) return notFound();
			const bad = h.failure("DELETE", `/milestones/${milestone.id}`);
			if (bad) return bad;
			// Its tasks stay, without a milestone (and without task history).
			for (const task of db.tasks)
				if (task.milestoneId === milestone.id) task.milestoneId = null;
			db.milestones = db.milestones.filter((m) => m.id !== milestone.id);
			return new HttpResponse(null, { status: 204 });
		}),
	];
}
