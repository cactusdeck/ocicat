import {
	addDays,
	CalendarDate,
	CreateCycleInput,
	CYCLE_MAX_WEEKS,
	type CycleDetailDTO,
	type CycleDTO,
	type CycleState,
	type CycleSummary,
	closedEndDate,
	daysBetween,
	nextCycleStart,
	type ProgressDTO,
	type ProjectDTO,
	type TaskSummaryDTO,
	UpdateCycleInput,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";
import type { TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";

/** A cycle as the server stores it: the state is worked out on read, from the caller's `today`. */
export interface FakeCycle {
	id: string;
	projectId: string;
	number: number;
	name: string | null;
	startDate: string;
	endDate: string;
	closedAt: number | null;
	summary: CycleSummary | null;
}

/** The server's `cycleState` (core `cycleRules.ts`). */
export function cycleStateOf(
	c: Pick<FakeCycle, "startDate" | "endDate" | "closedAt">,
	today: string,
): CycleState {
	if (c.closedAt !== null) return "closed";
	if (today < c.startDate) return "upcoming";
	if (today <= c.endDate) return "active";
	return "ended";
}

export const cycleDto = (c: FakeCycle, today: string): CycleDTO => ({
	id: c.id,
	projectId: c.projectId,
	number: c.number,
	name: c.name,
	startDate: c.startDate,
	endDate: c.endDate,
	state: cycleStateOf(c, today),
	closedAt: c.closedAt,
	summary: c.summary,
});

/** The cycles of a project as the server lists them: by start date, then number. */
export const cyclesOfProject = (db: FakeDb, projectId: string) =>
	db.cycles
		.filter((c) => c.projectId === projectId)
		.sort(
			(a, b) =>
				(a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0) ||
				a.number - b.number,
		);

/** The settings of a project's cycles (off and two weeks until someone changes them). */
export const cycleSettingsOf = (db: FakeDb, projectId: string) => ({
	cyclesEnabled: false,
	cycleWeeks: 2,
	...db.cycleSettings[projectId],
});

/** The server's `assertValidCycle` (same message and `details`); null when `cycleId` can hold a task of the project. */
export function cycleProblem(
	db: FakeDb,
	projectId: string,
	cycleId: string | null,
) {
	if (cycleId === null) return null;
	const cycle = db.cycles.find((c) => c.id === cycleId);
	if (cycle && cycle.projectId === projectId && cycle.closedAt === null)
		return null;
	return {
		message: "Ese ciclo no existe en este proyecto o ya está cerrado",
		valid: cyclesOfProject(db, projectId)
			.filter((c) => c.closedAt === null)
			.map(({ id, number, name }) => ({ id, number, name })),
	};
}

/** `progressOfCycle` (and of a milestone): tasks and points per status category; `percent` is whole, done / (total - canceled). */
export function progressOfTasks(
	db: FakeDb,
	tasks: TaskSummaryDTO[],
): ProgressDTO {
	const zero = () => ({ unstarted: 0, started: 0, done: 0, canceled: 0 });
	const taskCount = zero();
	const points = zero();
	for (const task of tasks) {
		const category = db.statuses.find((s) => s.id === task.statusId)
			?.category as keyof ReturnType<typeof zero> | undefined;
		if (!category) continue;
		taskCount[category] += 1;
		points[category] += task.estimate ?? 0;
	}
	const counted = taskCount.unstarted + taskCount.started + taskCount.done;
	return {
		tasks: taskCount,
		points,
		percent: counted === 0 ? 0 : Math.floor((100 * taskCount.done) / counted),
	};
}

/** The fake of the cycle routes, copied from `apps/server/src/http/routes/cycles.ts` and core's `cycles.ts`. */
export function cycleHandlers(db: FakeDb, h: TaskHandlerHelpers) {
	const { err } = h;
	const projectNotFound = () =>
		err(404, "not_found", "No encontramos ese proyecto");
	const cycleNotFound = () => err(404, "not_found", "No encontramos ese ciclo");

	const invalid = (field: string, message: string, extra: object = {}) =>
		err(422, "validation", message, { field, ...extra });
	const invalidIssue = (issues: { path: PropertyKey[]; message: string }[]) => {
		const first = issues[0];
		const field = (first?.path ?? []).map(String).join(".");
		return invalid(
			field,
			`Valor no válido en «${field}»: ${first?.message ?? ""}`,
		);
	};

	/** The caller's day: `?today=` must be a real date; the real server falls back to its own. */
	const todayOf = (request: Request): string | { reply: Response } => {
		const today =
			new URL(request.url).searchParams.get("today") ??
			new Date().toISOString().slice(0, 10);
		return CalendarDate.safeParse(today).success
			? today
			: { reply: invalid("today", "Valor no válido en «today»") };
	};

	/** Reading needs project.read; writing project.write (a guest only reads) on a project that is not archived. */
	const project = (
		projectId: string | readonly string[] | undefined,
		write: boolean,
	): { reply: Response } | { project: ProjectDTO } => {
		const found = db.projects.find((p) => p.id === projectId);
		if (!found || !h.canRead(found)) return { reply: projectNotFound() };
		if (write) {
			if (!h.canManage(found)) return { reply: h.forbidden() };
			if (found.archivedAt !== null)
				return { reply: err(409, "conflict", "El proyecto está archivado") };
		}
		return { project: found };
	};
	const ofCycle = (
		id: string | readonly string[] | undefined,
		write: boolean,
	): { reply: Response } | { cycle: FakeCycle; project: ProjectDTO } => {
		const cycle = db.cycles.find((c) => c.id === id);
		if (!cycle) return { reply: cycleNotFound() };
		const found = project(cycle.projectId, write);
		if ("reply" in found)
			return {
				reply: found.reply.status === 404 ? cycleNotFound() : found.reply,
			};
		return { cycle, project: found.project };
	};

	/** Both ends included, from one day to 12 weeks. */
	const rangeProblem = (startDate: string, endDate: string) => {
		const days = daysBetween(startDate, endDate) + 1;
		if (days < 1)
			return invalid("endDate", "El ciclo no puede terminar antes de empezar");
		if (days > CYCLE_MAX_WEEKS * 7)
			return invalid(
				"endDate",
				`Un ciclo dura como máximo ${CYCLE_MAX_WEEKS} semanas`,
				{ limit: CYCLE_MAX_WEEKS },
			);
		return null;
	};
	const overlapProblem = (
		projectId: string,
		startDate: string,
		endDate: string,
		exceptId?: string,
	) => {
		const clash = db.cycles.find(
			(c) =>
				c.projectId === projectId &&
				c.id !== exceptId &&
				c.startDate <= endDate &&
				c.endDate >= startDate,
		);
		return clash
			? err(
					409,
					"conflict",
					`Las fechas se solapan con el Ciclo ${clash.number}`,
					{
						field: "startDate",
						cycleId: clash.id,
						number: clash.number,
					},
				)
			: null;
	};

	const detailOf = (c: FakeCycle, today: string): CycleDetailDTO => ({
		...cycleDto(c, today),
		progress: progressOfTasks(
			db,
			db.tasks.filter((t) => t.cycleId === c.id),
		),
	});

	return [
		http.get(`${BASE}/projects/:id/cycles`, ({ request, params }) => {
			if (!h.me()) return h.unauth();
			const today = todayOf(request);
			if (typeof today !== "string") return today.reply;
			const include = new URL(request.url).searchParams.get("include");
			if (include !== null && include !== "open" && include !== "all")
				return invalid("include", "«include» es «open» o «all»");
			const found = project(params.id, false);
			if ("reply" in found) return found.reply;
			const bad = h.failure("GET", `/projects/${found.project.id}/cycles`);
			if (bad) return bad;
			db.reads.push(`/projects/${found.project.id}/cycles`);
			return HttpResponse.json(
				cyclesOfProject(db, found.project.id)
					.filter((c) => include === "all" || c.closedAt === null)
					.map((c) => cycleDto(c, today)),
			);
		}),

		http.post(`${BASE}/projects/:id/cycles`, async ({ request, params }) => {
			const body = await h.rec("POST", request);
			if (!h.me()) return h.unauth();
			const today = todayOf(request);
			if (typeof today !== "string") return today.reply;
			const parsed = CreateCycleInput.safeParse(body ?? {});
			const found = project(params.id, true);
			if ("reply" in found) return found.reply;
			if (!parsed.success) return invalidIssue(parsed.error.issues);
			const bad = h.failure("POST", `/projects/${found.project.id}/cycles`);
			if (bad) return bad;
			const data = parsed.data;
			if (data.endDate !== undefined && data.startDate === undefined)
				return invalid("startDate", "Indica también cuándo empieza el ciclo");
			const mine = cyclesOfProject(db, found.project.id);
			const last = [...mine].sort((a, b) =>
				a.endDate < b.endDate ? 1 : a.endDate > b.endDate ? -1 : 0,
			)[0];
			const fallback = last ? nextCycleStart(last.endDate, today) : today;
			const startDate = data.startDate ?? fallback;
			const endDate =
				data.endDate ??
				addDays(
					startDate,
					cycleSettingsOf(db, found.project.id).cycleWeeks * 7 - 1,
				);
			const range = rangeProblem(startDate, endDate);
			if (range) return range;
			const clash = overlapProblem(found.project.id, startDate, endDate);
			if (clash) return clash;
			const cycle: FakeCycle = {
				id: h.id("cy"),
				projectId: found.project.id,
				number: Math.max(0, ...mine.map((c) => c.number)) + 1,
				name: data.name ?? null,
				startDate,
				endDate,
				closedAt: null,
				summary: null,
			};
			db.cycles.push(cycle);
			return HttpResponse.json(cycleDto(cycle, today), { status: 201 });
		}),

		http.get(`${BASE}/cycles/:id`, ({ request, params }) => {
			if (!h.me()) return h.unauth();
			const today = todayOf(request);
			if (typeof today !== "string") return today.reply;
			const found = ofCycle(params.id, false);
			if ("reply" in found) return found.reply;
			const bad = h.failure("GET", `/cycles/${found.cycle.id}`);
			if (bad) return bad;
			db.reads.push(`/cycles/${found.cycle.id}`);
			return HttpResponse.json(detailOf(found.cycle, today));
		}),

		http.patch(`${BASE}/cycles/:id`, async ({ request, params }) => {
			const body = await h.rec("PATCH", request);
			if (!h.me()) return h.unauth();
			const today = todayOf(request);
			if (typeof today !== "string") return today.reply;
			const parsed = UpdateCycleInput.safeParse(body ?? {});
			const found = ofCycle(params.id, true);
			if ("reply" in found) return found.reply;
			if (!parsed.success) return invalidIssue(parsed.error.issues);
			const bad = h.failure("PATCH", `/cycles/${found.cycle.id}`);
			if (bad) return bad;
			const { cycle } = found;
			const data = parsed.data;
			const startDate = data.startDate ?? cycle.startDate;
			const endDate = data.endDate ?? cycle.endDate;
			const datesChange =
				startDate !== cycle.startDate || endDate !== cycle.endDate;
			if (datesChange && cycle.closedAt !== null)
				return err(409, "conflict", "Un ciclo cerrado ya no cambia de fechas", {
					field: data.startDate !== undefined ? "startDate" : "endDate",
				});
			if (datesChange) {
				const range = rangeProblem(startDate, endDate);
				if (range) return range;
				const clash = overlapProblem(
					cycle.projectId,
					startDate,
					endDate,
					cycle.id,
				);
				if (clash) return clash;
				cycle.startDate = startDate;
				cycle.endDate = endDate;
			}
			if (data.name !== undefined) cycle.name = data.name;
			return HttpResponse.json(cycleDto(cycle, today));
		}),

		http.delete(`${BASE}/cycles/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			if (!h.me()) return h.unauth();
			const found = ofCycle(params.id, true);
			if ("reply" in found) return found.reply;
			const bad = h.failure("DELETE", `/cycles/${found.cycle.id}`);
			if (bad) return bad;
			if (found.cycle.closedAt !== null)
				return err(409, "conflict", "Un ciclo cerrado no se puede borrar");
			for (const task of db.tasks)
				if (task.cycleId === found.cycle.id) task.cycleId = null;
			db.cycles = db.cycles.filter((c) => c.id !== found.cycle.id);
			return new HttpResponse(null, { status: 204 });
		}),

		http.post(`${BASE}/cycles/:id/close`, async ({ request, params }) => {
			await h.rec("POST", request);
			if (!h.me()) return h.unauth();
			const today = todayOf(request);
			if (typeof today !== "string") return today.reply;
			const found = ofCycle(params.id, true);
			if ("reply" in found) return found.reply;
			const bad = h.failure("POST", `/cycles/${found.cycle.id}/close`);
			if (bad) return bad;
			const { cycle } = found;
			if (cycle.closedAt !== null)
				return err(409, "conflict", "Ese ciclo ya está cerrado");
			const settings = cycleSettingsOf(db, cycle.projectId);
			const progress = progressOfTasks(
				db,
				db.tasks.filter((t) => t.cycleId === cycle.id),
			);
			// `closeAndCarry`: closed early it gives back the days it did not use; then the next open
			// cycle that starts after it, a new one, or none.
			cycle.endDate = closedEndDate(cycle, today);
			let next = cyclesOfProject(db, cycle.projectId).find(
				(c) => c.closedAt === null && c.startDate > cycle.endDate,
			);
			if (!next && settings.cyclesEnabled) {
				const mine = cyclesOfProject(db, cycle.projectId);
				const lastEnd = [cycle.endDate, ...mine.map((c) => c.endDate)]
					.sort()
					.reverse()[0] as string;
				const startDate = nextCycleStart(lastEnd, today);
				next = {
					id: h.id("cy"),
					projectId: cycle.projectId,
					number: Math.max(0, ...mine.map((c) => c.number)) + 1,
					name: null,
					startDate,
					endDate: addDays(startDate, settings.cycleWeeks * 7 - 1),
					closedAt: null,
					summary: null,
				};
				db.cycles.push(next);
			}
			const open = new Set(
				db.statuses
					.filter(
						(s) =>
							s.projectId === cycle.projectId &&
							(s.category === "unstarted" || s.category === "started"),
					)
					.map((s) => s.id),
			);
			for (const task of db.tasks) {
				if (task.cycleId !== cycle.id || !open.has(task.statusId)) continue;
				task.cycleId = next?.id ?? null;
				db.events.push({
					id: h.id("e"),
					taskId: task.id,
					actorId: (h.me() as { id: string }).id,
					via: "web",
					clientName: null,
					kind: "cycle",
					data: { from: cycle.id, to: next?.id ?? null, carried: true },
					createdAt: Date.now(),
				});
			}
			cycle.closedAt = Date.now();
			cycle.summary = {
				done: progress.tasks.done,
				canceled: progress.tasks.canceled,
				carried: progress.tasks.unstarted + progress.tasks.started,
				points: {
					done: progress.points.done,
					total:
						progress.points.unstarted +
						progress.points.started +
						progress.points.done,
				},
			};
			return HttpResponse.json(cycleDto(cycle, today));
		}),
	];
}
