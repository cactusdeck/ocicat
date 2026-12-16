import {
	type CreatedTokenDTO,
	CreateTokenInput,
	MAX_TOKENS_PER_USER,
	type TokenDTO,
	type WorkspaceDTO,
} from "@ocicat/shared";
import { HttpResponse, http } from "msw";
import type { McpSessionDTO } from "../api/tokens";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";
const DAY_MS = 86_400_000;
const NO_CONTENT = () => new HttpResponse(null, { status: 204 });

/** A token as stored: the DTO plus its owner (the secret is never kept, as on the server). */
export interface FakeToken extends TokenDTO {
	userId: string;
	/** Who made it; `null` for a token made with 1.0.0 (unknown). Left out: someone known. */
	createdBy?: string | null;
}

/** An MCP session in the server's memory: it belongs to one person in one workspace. */
export interface FakeMcpSession extends McpSessionDTO {
	userId: string;
	workspaceId: string;
}

export interface TokenHandlerHelpers {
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
	id(prefix: string): string;
	ws(ref: string | readonly string[] | undefined): WorkspaceDTO | undefined;
}

const ALPHABET =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const material = (n: number, seed: number) =>
	Array.from({ length: n }, (_, i) => ALPHABET[(seed * 7 + i * 13) % 62]).join(
		"",
	);

/**
 * The fake of `apps/server/src/http/routes/{tokens,mcpConnections}.ts` and core's `tokens.ts`:
 * browser session only; a space the person is not in is 404; the secret comes back once, on create.
 */
export function tokenHandlers(db: FakeDb, h: TokenHandlerHelpers) {
	const { err } = h;
	const roleIn = (wsId: string, userId: string) =>
		db.members[wsId]?.find((m) => m.user.id === userId)?.role ?? null;
	const gate = (
		ref: string | readonly string[] | undefined,
	): { ws: WorkspaceDTO; userId: string } | { reply: Response } => {
		const me = h.me();
		if (!me) return { reply: h.unauth() };
		const ws = h.ws(ref);
		if (!ws || !roleIn(ws.id, me.id))
			return {
				reply: err(404, "not_found", "No encontramos ese espacio de trabajo"),
			};
		return { ws, userId: me.id };
	};
	const toDto = ({
		userId: _owner,
		createdBy: _by,
		...dto
	}: FakeToken): TokenDTO => dto;

	return [
		http.get(`${BASE}/workspaces/:ws/tokens`, ({ params }) => {
			const g = gate(params.ws);
			if ("reply" in g) return g.reply;
			return HttpResponse.json(
				db.tokens
					.filter((t) => t.userId === g.userId && t.workspaceId === g.ws.id)
					.map(toDto)
					.sort((a, b) => b.createdAt - a.createdAt),
			);
		}),
		http.post(`${BASE}/workspaces/:ws/tokens`, async ({ request, params }) => {
			const body = await h.rec("POST", request);
			const g = gate(params.ws);
			if ("reply" in g) return g.reply;
			const bad = h.failure("POST", `/workspaces/${String(params.ws)}/tokens`);
			if (bad) return bad;
			const parsed = CreateTokenInput.safeParse({
				...body,
				workspaceId: g.ws.id,
			});
			if (!parsed.success)
				return err(422, "validation", "Check the data", {
					field: String(parsed.error.issues[0]?.path[0] ?? ""),
				});
			const input = parsed.data;
			if (roleIn(g.ws.id, g.userId) === "guest" && input.scope === "write")
				return err(
					403,
					"forbidden",
					"Un invitado solo puede crear tokens de lectura",
				);
			if (input.projectIds !== null) {
				const known = new Set(
					db.projects.filter((p) => p.workspaceId === g.ws.id).map((p) => p.id),
				);
				if (
					input.projectIds.length === 0 ||
					input.projectIds.some((p) => !known.has(p))
				)
					return err(422, "validation", "Alguno de los proyectos no existe", {
						field: "projectIds",
					});
			}
			const now = Date.now();
			if (
				db.tokens.filter(
					(t) =>
						t.userId === g.userId &&
						t.revokedAt === null &&
						(t.expiresAt === null || t.expiresAt > now),
				).length >= MAX_TOKENS_PER_USER
			)
				return err(409, "conflict", "You already have too many active tokens");
			const n = db.nextId++;
			const prefix = material(8, n);
			const stored: FakeToken = {
				id: h.id("tok"),
				userId: g.userId,
				workspaceId: g.ws.id,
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
				kind: "pat",
			};
			db.tokens.push(stored);
			const created: CreatedTokenDTO = {
				...toDto(stored),
				token: `ocicat_pat_${prefix}_${material(32, n + 5)}`,
			};
			return HttpResponse.json(created, { status: 201 });
		}),
		http.delete(`${BASE}/tokens/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			const me = h.me();
			if (!me) return h.unauth();
			const bad = h.failure("DELETE", `/tokens/${String(params.id)}`);
			if (bad) return bad;
			const token = db.tokens.find(
				(t) => t.id === params.id && t.userId === me.id,
			);
			if (!token) return err(404, "not_found", "No encontramos ese token");
			token.revokedAt ??= Date.now();
			return NO_CONTENT();
		}),
		http.get(`${BASE}/workspaces/:ws/mcp-connections`, ({ params }) => {
			const g = gate(params.ws);
			if ("reply" in g) return g.reply;
			return HttpResponse.json({
				sessions: db.mcpSessions
					.filter((s) => s.userId === g.userId && s.workspaceId === g.ws.id)
					.map(({ userId: _u, workspaceId: _w, ...s }) => s),
			});
		}),
	];
}
