import {
	type AgentDTO,
	type AgentWebhookDTO,
	type ConsentRequestDTO,
	CreateAgentInput,
	type CreatedTokenDTO,
	CreateTokenInput,
	SetAgentWebhookInput,
	type UnattributedAgentTokenDTO,
	UpdateAgentInput,
	type WorkspaceDTO,
} from "@ocicat/shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";
import type { TokenHandlerHelpers } from "./tokenHandlers";

const BASE = "/api/v1";
const DAY_MS = 86_400_000;

/**
 * The save-time check of `apps/server/src/webhooks.ts` (`checkTarget`), for IP
 * literals only: the fake resolves no names. `null` when the address passes.
 * Like `webhookAddressCheck`, someone who does not run the installation gets
 * one generic reason instead of `private` or `blocked`.
 */
export function refusal(
	url: string,
	allowPrivate: boolean,
	detailed: boolean,
): { reason: string; message: string } | null {
	const found = addressRefusal(url, allowPrivate);
	if (found && !detailed && found.reason !== "http")
		return { reason: "refused", message: "No se puede usar esa dirección" };
	return found;
}

function addressRefusal(
	url: string,
	allowPrivate: boolean,
): { reason: string; message: string } | null {
	const parsed = new URL(url);
	if (parsed.protocol === "http:" && !allowPrivate)
		return {
			reason: "http",
			message:
				"Una dirección http solo se admite marcada como red local; usa https o marca «Red local»",
		};
	const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(parsed.hostname);
	if (!ip) return null;
	const [a, b] = [Number(ip[1]), Number(ip[2])];
	if (a === 0 || a >= 224 || (a === 169 && b === 254))
		return {
			reason: "blocked",
			message:
				"Esa dirección no está permitida (enlace local, metadatos, multidifusión, documentación o reservada)",
		};
	const isPrivate =
		a === 10 ||
		a === 127 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 100 && b >= 64 && b <= 127);
	if (isPrivate && !allowPrivate)
		return {
			reason: "private",
			message:
				"Es una dirección de red privada: márcala como red local para usarla",
		};
	return null;
}

/** An agent member as stored: the DTO (minus the live token count) plus where it lives. */
export interface FakeAgent extends Omit<AgentDTO, "tokens"> {
	workspaceId: string;
	/** What the next `PUT …/webhook` says about deliveries (the fake does not deliver). */
	failures: number;
}

/** One pending OAuth authorization, as `/oauth/authorize` would have sealed it. */
export interface FakeConsent {
	/** `expired` answers 410. */
	state: "open" | "expired";
	request: ConsentRequestDTO;
	redirectUri: string;
	clientState: string | null;
}

export interface AgentHandlerHelpers extends TokenHandlerHelpers {
	me(): { id: string; isInstanceAdmin: boolean } | null;
	forbidden(): Response;
	roleIn(wsId: string): string | undefined;
}

const ALPHABET =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const material = (n: number, seed: number) =>
	Array.from({ length: n }, (_, i) => ALPHABET[(seed * 7 + i * 13) % 62]).join(
		"",
	);

/**
 * The fake of `apps/server/src/http/routes/{agents,oauth2}.ts`: agent routes are for admins of the
 * workspace (an outsider gets 404, a member 403); secrets (token, webhook) come back once.
 */
export function agentHandlers(db: FakeDb, h: AgentHandlerHelpers) {
	const { err } = h;
	const liveTokens = (agentId: string) =>
		db.tokens.filter(
			(t) =>
				t.userId === agentId &&
				t.revokedAt === null &&
				(t.expiresAt === null || t.expiresAt > Date.now()),
		).length;
	const toDto = ({
		workspaceId: _w,
		failures: _f,
		...agent
	}: FakeAgent): AgentDTO => ({
		...agent,
		tokens: liveTokens(agent.id),
	});
	/** Admin of the workspace, or the reply the server gives. */
	const adminOf = (
		ref: string | readonly string[] | undefined,
	): { ws: WorkspaceDTO } | { reply: Response } => {
		const me = h.me();
		if (!me) return { reply: h.unauth() };
		const ws = h.ws(ref);
		const role = ws ? h.roleIn(ws.id) : undefined;
		if (!ws || !role)
			return {
				reply: err(404, "not_found", "No encontramos ese espacio de trabajo"),
			};
		if (role !== "admin") return { reply: h.forbidden() };
		return { ws };
	};
	const agentFor = (
		id: string | readonly string[] | undefined,
	): { agent: FakeAgent } | { reply: Response } => {
		const me = h.me();
		if (!me) return { reply: h.unauth() };
		const agent = db.agents.find((a) => a.id === id);
		if (!agent || !h.roleIn(agent.workspaceId))
			return { reply: err(404, "not_found", "No encontramos ese agente") };
		if (h.roleIn(agent.workspaceId) !== "admin")
			return { reply: h.forbidden() };
		return { agent };
	};
	const hookDto = (
		url: string,
		allowPrivate: boolean,
		old?: AgentWebhookDTO | null,
	): AgentWebhookDTO => ({
		url,
		allowPrivate,
		lastStatus: old?.lastStatus ?? null,
		lastAt: old?.lastAt ?? null,
		paused: old?.paused ?? null,
	});

	return [
		http.get(`${BASE}/workspaces/:ws/agents`, ({ params }) => {
			const g = adminOf(params.ws);
			if ("reply" in g) return g.reply;
			const bad = h.failure("GET", `/workspaces/${g.ws.id}/agents`);
			if (bad) return bad;
			return HttpResponse.json(
				db.agents
					.filter((a) => a.workspaceId === g.ws.id)
					.map(toDto)
					.sort((a, b) => a.name.localeCompare(b.name)),
			);
		}),
		http.post(`${BASE}/workspaces/:ws/agents`, async ({ request, params }) => {
			const body = await h.rec("POST", request);
			const g = adminOf(params.ws);
			if ("reply" in g) return g.reply;
			const bad = h.failure("POST", `/workspaces/${g.ws.id}/agents`);
			if (bad) return bad;
			const parsed = CreateAgentInput.safeParse({
				...body,
				workspaceId: g.ws.id,
			});
			if (!parsed.success)
				return err(422, "validation", "Check the data", {
					field: String(parsed.error.issues[0]?.path[0] ?? ""),
				});
			const known = new Set(
				db.projects.filter((p) => p.workspaceId === g.ws.id).map((p) => p.id),
			);
			const projectIds = [...new Set(parsed.data.projectIds ?? [])];
			if (projectIds.some((p) => !known.has(p)))
				return err(
					422,
					"validation",
					"Alguno de los proyectos no existe en este espacio",
					{ field: "projectIds" },
				);
			const agent: FakeAgent = {
				id: h.id("agent"),
				workspaceId: g.ws.id,
				name: parsed.data.name,
				avatarUrl: null,
				avatarColor: parsed.data.avatarColor ?? "green",
				createdAt: Date.now(),
				disabled: false,
				webhook: null,
				failures: 0,
			};
			db.agents.push(agent);
			for (const pid of projectIds)
				db.projectMembers[pid] = [...(db.projectMembers[pid] ?? []), agent.id];
			return HttpResponse.json(toDto(agent), { status: 201 });
		}),
		http.patch(`${BASE}/agents/:id`, async ({ request, params }) => {
			const body = await h.rec("PATCH", request);
			const g = agentFor(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("PATCH", `/agents/${g.agent.id}`);
			if (bad) return bad;
			const parsed = UpdateAgentInput.safeParse(body);
			if (!parsed.success)
				return err(422, "validation", "Check the data", {
					field: String(parsed.error.issues[0]?.path[0] ?? ""),
				});
			Object.assign(g.agent, parsed.data);
			return HttpResponse.json(toDto(g.agent));
		}),
		...(["disable", "enable"] as const).map((action) =>
			http.post(`${BASE}/agents/:id/${action}`, async ({ request, params }) => {
				await h.rec("POST", request);
				const g = agentFor(params.id);
				if ("reply" in g) return g.reply;
				g.agent.disabled = action === "disable";
				if (action === "disable")
					for (const t of db.tokens)
						if (t.userId === g.agent.id) t.revokedAt ??= Date.now();
				return HttpResponse.json(toDto(g.agent));
			}),
		),
		http.get(`${BASE}/agents/:id/mcp-connections`, ({ params }) => {
			const g = agentFor(params.id);
			if ("reply" in g) return g.reply;
			return HttpResponse.json({
				sessions: db.mcpSessions
					.filter(
						(s) =>
							s.userId === g.agent.id && s.workspaceId === g.agent.workspaceId,
					)
					.map(({ userId: _u, workspaceId: _w, id: _id, ...s }) => s),
			});
		}),
		http.get(
			`${BASE}/workspaces/:ws/agent-tokens/unattributed`,
			({ params }) => {
				const g = adminOf(params.ws);
				if ("reply" in g) return g.reply;
				const bad = h.failure(
					"GET",
					`/workspaces/${g.ws.id}/agent-tokens/unattributed`,
				);
				if (bad) return bad;
				const now = Date.now();
				const list: UnattributedAgentTokenDTO[] = [];
				for (const t of db.tokens) {
					const agent = db.agents.find(
						(a) => a.id === t.userId && a.workspaceId === g.ws.id,
					);
					const live =
						t.revokedAt === null && (t.expiresAt === null || t.expiresAt > now);
					if (!agent || t.createdBy !== null || !live) continue;
					const { userId: _u, createdBy: _c, ...dto } = t;
					list.push({ ...dto, agentId: agent.id, agentName: agent.name });
				}
				return HttpResponse.json(
					list.sort((a, b) => a.createdAt - b.createdAt),
				);
			},
		),
		http.get(`${BASE}/agents/:id/tokens`, ({ params }) => {
			const g = agentFor(params.id);
			if ("reply" in g) return g.reply;
			return HttpResponse.json(
				db.tokens
					.filter((t) => t.userId === g.agent.id)
					.map(({ userId: _u, createdBy: _c, ...t }) => t)
					.sort((a, b) => b.createdAt - a.createdAt),
			);
		}),
		http.post(`${BASE}/agents/:id/tokens`, async ({ request, params }) => {
			const body = await h.rec("POST", request);
			const g = agentFor(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("POST", `/agents/${g.agent.id}/tokens`);
			if (bad) return bad;
			const parsed = CreateTokenInput.safeParse({
				...body,
				workspaceId: g.agent.workspaceId,
			});
			if (!parsed.success)
				return err(422, "validation", "Check the data", {
					field: String(parsed.error.issues[0]?.path[0] ?? ""),
				});
			if (g.agent.disabled)
				return err(
					422,
					"validation",
					"El agente está desactivado y no puede tener tokens nuevos",
					{ field: "agentId" },
				);
			const input = parsed.data;
			const now = Date.now();
			const n = db.nextId++;
			const prefix = material(8, n);
			const stored = {
				id: h.id("tok"),
				userId: g.agent.id,
				workspaceId: g.agent.workspaceId,
				name: input.name,
				prefix,
				scope: input.scope,
				projectIds: input.projectIds,
				createdAt: now,
				lastUsedAt: null,
				expiresAt:
					input.expiresInDays === null
						? null
						: now + input.expiresInDays * DAY_MS,
				revokedAt: null,
				clientName: null,
				kind: "pat" as const,
				createdBy: h.me()?.id ?? null,
			};
			db.tokens.push(stored);
			const { userId: _u, createdBy: _c, ...dto } = stored;
			const created: CreatedTokenDTO = {
				...dto,
				token: `ocicat_pat_${prefix}_${material(32, n + 5)}`,
			};
			return HttpResponse.json(created, { status: 201 });
		}),
		http.delete(
			`${BASE}/agents/:id/tokens/:tokenId`,
			async ({ request, params }) => {
				await h.rec("DELETE", request);
				const g = agentFor(params.id);
				if ("reply" in g) return g.reply;
				const bad = h.failure("DELETE", `/agents/${g.agent.id}/tokens/x`);
				if (bad) return bad;
				const token = db.tokens.find(
					(t) => t.id === params.tokenId && t.userId === g.agent.id,
				);
				if (!token) return err(404, "not_found", "No encontramos ese token");
				token.revokedAt ??= Date.now();
				return new HttpResponse(null, { status: 204 });
			},
		),
		http.put(`${BASE}/agents/:id/webhook`, async ({ request, params }) => {
			const body = await h.rec("PUT", request);
			const g = agentFor(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("PUT", `/agents/${g.agent.id}/webhook`);
			if (bad) return bad;
			const parsed = SetAgentWebhookInput.safeParse(body);
			if (!parsed.success)
				return err(422, "validation", "Check the data", {
					field: String(parsed.error.issues[0]?.path[0] ?? "url"),
				});
			const input = parsed.data;
			const agent = g.agent;
			if (input.url === null) {
				agent.webhook = null;
				return HttpResponse.json({ webhook: null, secret: null });
			}
			const old = agent.webhook;
			const moved = old?.url !== input.url;
			const rotate = input.rotateSecret === true;
			const allowPrivate = moved
				? (input.allowPrivate ?? false)
				: (input.allowPrivate ?? old?.allowPrivate ?? false);
			// Only an installation admin puts the mark on an address; keeping or clearing it is fine.
			const kept = !moved && old?.allowPrivate === true;
			if (allowPrivate && !kept && !h.me()?.isInstanceAdmin)
				return err(
					403,
					"forbidden",
					"Solo quien administra la instalación puede marcar una dirección como red local",
					{ field: "allowPrivate" },
				);
			const refused = refusal(
				input.url,
				allowPrivate,
				h.me()?.isInstanceAdmin === true,
			);
			if (refused)
				return err(422, "validation", refused.message, {
					field: "url",
					reason: refused.reason,
				});
			const next = hookDto(input.url, allowPrivate, moved ? null : old);
			if (
				moved ||
				rotate ||
				input.resume ||
				allowPrivate !== (old?.allowPrivate ?? false)
			)
				next.paused = null;
			agent.webhook = next;
			const n = db.nextId++;
			return HttpResponse.json({
				webhook: next,
				secret: !old || rotate ? `whsec_${material(32, n)}` : null,
			});
		}),
		http.patch(
			`${BASE}/projects/:id/agent-instructions`,
			async ({ request, params }) => {
				const body = await h.rec("PATCH", request);
				const me = h.me();
				if (!me) return h.unauth();
				const project = db.projects.find((p) => p.id === params.id);
				if (!project || !h.roleIn(project.workspaceId))
					return err(404, "not_found", "No encontramos ese proyecto");
				if (h.roleIn(project.workspaceId) === "guest") return h.forbidden();
				const bad = h.failure(
					"PATCH",
					`/projects/${project.id}/agent-instructions`,
				);
				if (bad) return bad;
				const text = body?.agentInstructions;
				if (typeof text !== "string")
					return err(422, "validation", "Falta el texto de las instrucciones", {
						field: "agentInstructions",
					});
				if (text.length > 20_000)
					return err(422, "validation", "Too long", {
						field: "agentInstructions",
					});
				db.agentInstructions[project.id] = text;
				return new HttpResponse(null, { status: 204 });
			},
		),
		http.get(`${BASE}/oauth2/consent`, ({ request }) => {
			if (!h.me()) return h.unauth();
			const id = new URL(request.url).searchParams.get("request_id") ?? "";
			const found = db.consents[id];
			if (!found)
				return err(
					422,
					"validation",
					"La solicitud de autorización no es válida. Vuelve a empezar desde la aplicación que quiere conectarse.",
				);
			if (found.state === "expired")
				return err(410, "expired", "La solicitud caducó");
			return HttpResponse.json(found.request);
		}),
		http.post(`${BASE}/oauth2/consent/decision`, async ({ request }) => {
			const body = (await h.rec("POST", request)) as
				| {
						request_id?: string;
						decision?: string;
						workspaceId?: string;
						scope?: "read" | "write";
						projectIds?: string[] | null;
				  }
				| undefined;
			if (!h.me()) return h.unauth();
			const bad = h.failure("POST", "/oauth2/consent/decision");
			if (bad) return bad;
			const found = db.consents[body?.request_id ?? ""];
			if (!found)
				return err(
					422,
					"validation",
					"La solicitud de autorización no es válida. Vuelve a empezar desde la aplicación que quiere conectarse.",
				);
			if (found.state === "expired")
				return err(410, "expired", "La solicitud caducó");
			const to = (params: Record<string, string>) => {
				const url = new URL(found.redirectUri);
				for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
				if (found.clientState) url.searchParams.set("state", found.clientState);
				return HttpResponse.json({ redirect: url.toString() });
			};
			if (body?.decision === "deny") return to({ error: "access_denied" });
			const ws = found.request.workspaces.find(
				(w) => w.id === body?.workspaceId,
			);
			if (!ws)
				return err(404, "not_found", "No encontramos ese espacio de trabajo");
			if (!body?.scope)
				return err(422, "validation", "Choose a scope", { field: "scope" });
			if (body.scope === "write" && found.request.maxScope === "read")
				return err(422, "validation", "La aplicación solo pidió lectura", {
					field: "scope",
					valid: ["read"],
				});
			if (body.scope === "write" && !ws.canWrite)
				return err(403, "forbidden", "A guest can only grant read");
			if (body.projectIds && body.projectIds.length === 0)
				return err(422, "validation", "Elige al menos un proyecto", {
					field: "projectIds",
				});
			db.consentDecisions.push({
				workspaceId: ws.id,
				scope: body.scope,
				projectIds: body.projectIds ?? null,
			});
			return to({ code: "fake-code" });
		}),
	];
}
