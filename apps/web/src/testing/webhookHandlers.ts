import {
	CreateWebhookInput,
	UpdateWebhookInput,
	WEBHOOK_HISTORY,
	WEBHOOKS_PER_WORKSPACE,
	type WebhookDeliveryDTO,
	type WebhookDeliveryEvent,
	type WebhookDTO,
	type WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import { refusal } from "./agentHandlers";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";

/** A workspace webhook as the fake server keeps it. */
export interface FakeWebhook extends WebhookDTO {
	workspaceId: string;
}

/** One delivery of a webhook's history, as the fake server keeps it. */
export interface FakeWebhookDelivery extends WebhookDeliveryDTO {
	webhookId: string;
}

/** What the receiver answers a delivery sent at once ("Probar", "Reenviar"): `status: null` is no answer. */
export interface FakeWebhookAnswer {
	status: number | null;
	durationMs: number | null;
}

export const makeFakeWebhook = (
	over: Partial<FakeWebhook> = {},
): FakeWebhook => ({
	id: "wh1",
	workspaceId: "w1",
	url: "https://hooks.example.com/pulso",
	events: ["task.created", "comment.created"],
	projectIds: null,
	active: true,
	pausedReason: null,
	allowPrivate: false,
	lastStatus: null,
	lastAt: null,
	createdBy: "u1",
	createdAt: 1_700_000_000_000,
	...over,
});

export const makeFakeDelivery = (
	over: Partial<FakeWebhookDelivery> = {},
): FakeWebhookDelivery => ({
	id: "d1",
	webhookId: "wh1",
	event: "task.created",
	state: "done",
	attempt: 1,
	status: 200,
	durationMs: 42,
	createdAt: 1_700_000_100_000,
	lastAt: 1_700_000_100_000,
	...over,
});

export interface WebhookHandlerHelpers {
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
	me(): { id: string; isInstanceAdmin: boolean } | null;
	unauth(): Response;
	forbidden(): Response;
	roleIn(wsId: string): string | undefined;
	ws(ref: string | readonly string[] | undefined): WorkspaceDTO | undefined;
}

/** `parseInput` on the server: the first issue names the field. */
const invalid = (
	h: WebhookHandlerHelpers,
	issues: { path: PropertyKey[]; message: string }[],
) => {
	const field = issues[0]?.path.map(String).join(".") ?? "";
	return h.err(
		422,
		"validation",
		`Valor no válido${field ? ` en «${field}»` : ""}: ${issues[0]?.message ?? ""}`.trim(),
		{ field },
	);
};

const SECRET_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const fakeSecret = (seed: number) =>
	`whsec_${Array.from(
		{ length: 40 },
		(_, i) => SECRET_ALPHABET[(seed * 11 + i * 7) % 36],
	).join("")}`;

/**
 * The fake of `apps/server/src/http/routes/webhooks.ts` (and `core/services/webhooks.ts`):
 * admins of the workspace with a session only (a member or guest gets 403, an outsider 404);
 * the secret comes back once; "Probar" and "Reenviar" answer with the delivery's result
 * (`db.webhookAnswer`), which also becomes the webhook's last status.
 */
export function webhookHandlers(db: FakeDb, h: WebhookHandlerHelpers) {
	const { err } = h;
	const toDto = ({ workspaceId: _w, ...hook }: FakeWebhook): WebhookDTO => hook;
	const toDeliveryDto = ({
		webhookId: _h,
		...d
	}: FakeWebhookDelivery): WebhookDeliveryDTO => d;
	const instanceAdmin = () => h.me()?.isInstanceAdmin === true;

	/** `assertManages` on a workspace: 401, 404 for an outsider, 403 for a member or guest. */
	const managedWorkspace = (
		ref: string | readonly string[] | undefined,
	): { ws: WorkspaceDTO } | { reply: Response } => {
		if (!h.me()) return { reply: h.unauth() };
		const ws = h.ws(ref);
		if (!ws)
			return {
				reply: err(404, "not_found", "No encontramos ese espacio de trabajo"),
			};
		const role = h.roleIn(ws.id);
		if (!role)
			return {
				reply: err(404, "not_found", "No encontramos ese espacio de trabajo"),
			};
		if (role !== "admin") return { reply: h.forbidden() };
		return { ws };
	};
	/** `loadManaged`: an outsider learns nothing, as for a webhook that does not exist. */
	const managed = (
		id: string | readonly string[] | undefined,
	): { hook: FakeWebhook } | { reply: Response } => {
		if (!h.me()) return { reply: h.unauth() };
		const hook = db.webhooks.find((x) => x.id === id);
		const role = hook ? h.roleIn(hook.workspaceId) : undefined;
		if (!hook || !role)
			return { reply: err(404, "not_found", "No encontramos ese webhook") };
		if (role !== "admin") return { reply: h.forbidden() };
		return { hook };
	};
	const markRefused = () =>
		err(
			403,
			"forbidden",
			"Solo quien administra la instalación puede marcar una dirección como red local",
			{ field: "allowPrivate" },
		);
	const projectsRefused = (wsId: string, ids: string[] | null | undefined) =>
		ids &&
		!ids.every((pid) =>
			db.projects.some((p) => p.id === pid && p.workspaceId === wsId),
		)
			? err(
					422,
					"validation",
					"Alguno de esos proyectos no es de este espacio",
					{
						field: "projectIds",
					},
				)
			: null;
	const addressRefused = (url: string, allowPrivate: boolean) => {
		const refused = refusal(url, allowPrivate, instanceAdmin());
		return refused
			? err(422, "validation", refused.message, {
					field: "url",
					reason: refused.reason,
				})
			: null;
	};

	/** `deliverNow`: one attempt, final; a failure counts towards the pause like any other. */
	const deliverNow = (
		hook: FakeWebhook,
		event: WebhookDeliveryEvent,
	): WebhookDeliveryDTO => {
		const now = Date.now();
		const { status, durationMs } = db.webhookAnswer;
		const ok = status !== null && status >= 200 && status < 300;
		const delivery: FakeWebhookDelivery = {
			id: `d${db.nextId++}`,
			webhookId: hook.id,
			event,
			state: ok ? "done" : "failed",
			attempt: 1,
			status,
			durationMs,
			createdAt: now,
			lastAt: now,
		};
		db.webhookDeliveries.push(delivery);
		hook.lastStatus = status ?? 0;
		hook.lastAt = now;
		return toDeliveryDto(delivery);
	};

	return [
		http.get(`${BASE}/workspaces/:ws/webhooks`, ({ params }) => {
			const g = managedWorkspace(params.ws);
			if ("reply" in g) return g.reply;
			db.reads.push(`/workspaces/${g.ws.id}/webhooks`);
			return HttpResponse.json(
				db.webhooks
					.filter((x) => x.workspaceId === g.ws.id)
					.sort((a, b) => a.createdAt - b.createdAt)
					.map(toDto),
			);
		}),

		http.post(
			`${BASE}/workspaces/:ws/webhooks`,
			async ({ request, params }) => {
				const body = await h.rec("POST", request);
				const g = managedWorkspace(params.ws);
				if ("reply" in g) return g.reply;
				const bad = h.failure("POST", `/workspaces/${g.ws.id}/webhooks`);
				if (bad) return bad;
				const parsed = CreateWebhookInput.safeParse(body);
				if (!parsed.success) return invalid(h, parsed.error.issues);
				const input = parsed.data;
				const allowPrivate = input.allowPrivate ?? false;
				if (allowPrivate && !instanceAdmin()) return markRefused();
				const projects = projectsRefused(g.ws.id, input.projectIds);
				if (projects) return projects;
				const address = addressRefused(input.url, allowPrivate);
				if (address) return address;
				if (
					db.webhooks.filter((x) => x.workspaceId === g.ws.id).length >=
					WEBHOOKS_PER_WORKSPACE
				)
					return err(
						422,
						"validation",
						`Un espacio puede tener como máximo ${WEBHOOKS_PER_WORKSPACE} webhooks`,
						{ field: "url", max: WEBHOOKS_PER_WORKSPACE },
					);
				const n = db.nextId++;
				const hook = makeFakeWebhook({
					id: `wh${n}`,
					workspaceId: g.ws.id,
					url: input.url,
					events: input.events,
					projectIds: input.projectIds ?? null,
					allowPrivate,
					createdBy: h.me()?.id ?? null,
					createdAt: Date.now(),
				});
				db.webhooks.push(hook);
				return HttpResponse.json(
					{ webhook: toDto(hook), secret: fakeSecret(n) },
					{ status: 201 },
				);
			},
		),

		http.patch(`${BASE}/webhooks/:id`, async ({ request, params }) => {
			const body = await h.rec("PATCH", request);
			const g = managed(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("PATCH", `/webhooks/${g.hook.id}`);
			if (bad) return bad;
			const parsed = UpdateWebhookInput.safeParse(body);
			if (!parsed.success) return invalid(h, parsed.error.issues);
			const input = parsed.data;
			const hook = g.hook;
			const moved = input.url !== undefined && input.url !== hook.url;
			const allowPrivate = moved
				? (input.allowPrivate ?? false)
				: (input.allowPrivate ?? hook.allowPrivate);
			// Only an installation admin puts the mark on an address; keeping or clearing it is anyone's.
			const kept = !moved && hook.allowPrivate;
			if (allowPrivate && !kept && !instanceAdmin()) return markRefused();
			const projects = projectsRefused(hook.workspaceId, input.projectIds);
			if (projects) return projects;
			if (moved || allowPrivate !== hook.allowPrivate) {
				const address = addressRefused(input.url ?? hook.url, allowPrivate);
				if (address) return address;
			}
			const restart =
				moved || input.active === true || allowPrivate !== hook.allowPrivate;
			if (input.url !== undefined) hook.url = input.url;
			if (input.events !== undefined) hook.events = input.events;
			if (input.projectIds !== undefined) hook.projectIds = input.projectIds;
			if (input.active !== undefined) hook.active = input.active;
			hook.allowPrivate = allowPrivate;
			if (moved) {
				hook.lastStatus = null;
				hook.lastAt = null;
			}
			if (restart) hook.pausedReason = null;
			if (input.rotateSecret && hook.pausedReason === "secret")
				hook.pausedReason = null;
			return HttpResponse.json({
				webhook: toDto(hook),
				...(input.rotateSecret ? { secret: fakeSecret(db.nextId++) } : {}),
			});
		}),

		http.delete(`${BASE}/webhooks/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			const g = managed(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("DELETE", `/webhooks/${g.hook.id}`);
			if (bad) return bad;
			db.webhooks = db.webhooks.filter((x) => x.id !== g.hook.id);
			db.webhookDeliveries = db.webhookDeliveries.filter(
				(d) => d.webhookId !== g.hook.id,
			);
			return new HttpResponse(null, { status: 204 });
		}),

		http.post(`${BASE}/webhooks/:id/ping`, async ({ request, params }) => {
			await h.rec("POST", request);
			const g = managed(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("POST", `/webhooks/${g.hook.id}/ping`);
			if (bad) return bad;
			return HttpResponse.json(deliverNow(g.hook, "ping"));
		}),

		http.get(`${BASE}/webhooks/:id/deliveries`, ({ params }) => {
			const g = managed(params.id);
			if ("reply" in g) return g.reply;
			db.reads.push(`/webhooks/${g.hook.id}/deliveries`);
			return HttpResponse.json(
				db.webhookDeliveries
					.filter((d) => d.webhookId === g.hook.id)
					.sort((a, b) =>
						b.createdAt !== a.createdAt
							? b.createdAt - a.createdAt
							: a.id < b.id
								? 1
								: -1,
					)
					.slice(0, WEBHOOK_HISTORY)
					.map(toDeliveryDto),
			);
		}),

		http.post(
			`${BASE}/webhook-deliveries/:id/redeliver`,
			async ({ request, params }) => {
				await h.rec("POST", request);
				if (!h.me()) return h.unauth();
				const delivery = db.webhookDeliveries.find((d) => d.id === params.id);
				const g = delivery ? managed(delivery.webhookId) : null;
				if (!delivery || !g || ("reply" in g && g.reply.status === 404))
					return err(404, "not_found", "No encontramos esa entrega");
				if ("reply" in g) return g.reply;
				const bad = h.failure(
					"POST",
					`/webhook-deliveries/${delivery.id}/redeliver`,
				);
				if (bad) return bad;
				if (delivery.state === "pending")
					return err(
						409,
						"conflict",
						"Esa entrega todavía está pendiente; espera a que termine",
					);
				return HttpResponse.json(deliverNow(g.hook, delivery.event));
			},
		),
	];
}
