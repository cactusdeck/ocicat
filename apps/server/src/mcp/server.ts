import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import {
	type Actor,
	appNameOf,
	authenticateToken,
	type Ctx,
	getWorkspace,
	isLive,
	loadTokenByPrefix,
} from "@ocicat/core";
import {
	cleanClientName,
	DEFAULT_LOCALE,
	parseToken,
	stripToTokenAlphabet,
	TOOL_CALLS_PER_MIN,
	TOOL_CALLS_PER_TOKEN_PER_MIN,
	tokensEqual,
	unauthenticated,
} from "@ocicat/shared";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { MCP_NAME } from "../extensions/brand";
import { bearerOf, ONE_AUTHORIZATION, SESSION_OR_TOKEN } from "../http/bearer";
import { readBytes } from "../http/body";
import { closingResponse } from "../http/closing";
import { errorIn } from "../http/errors";
import { sessionCookieName } from "../http/session";
import { baseUrl } from "../http/wellKnown";
import { createIntake, type Intake } from "../intake";
import { createRateLimiter, type RateLimiter } from "../rateLimit";
import { errorText, failure, localeOf, type McpLocale } from "./format";
import type { ToolHost } from "./moduleTools";
import { registerPrompts } from "./prompts";
import {
	createRecentSessions,
	type RecentSession,
	type RecentSessions,
} from "./recent";
import { deleteNotAllowed, readOnlyToken } from "./refusals";
import { createSessions, type McpSession } from "./sessions";
import { answerCancelled, createLatch } from "./settle";
import { isWriteTool, registerTools } from "./tools";

/** The largest `/mcp` request body: 100 tasks of 10,000 characters still fit, and so does a 1 MiB `attach_file` in base64 (1.4 MB). */
const BODY_MAX_BYTES = 1.5 * 1024 * 1024;
const SWEEP_EVERY_MS = 30_000;
/** After the drain's bound: the answers of what was abandoned at it still leave. */
const STOP_MARGIN_MS = 500;

/** What every session is told, with the app's name (`appNameOf`). */
const instructions = (app: string) =>
	`${app} is a project board. Refer to things the way people do: tasks as "OCI-12", projects by key or name, people by name, e-mail or "me", statuses and labels by name. Responses are compact; pass detail "full" for more. An error says which field failed and lists the valid values. Call get_context first to learn a project's statuses, labels, custom fields, templates and instructions. Set type, epic and fields by name.`;

export type Mcp = {
	/** Serves `POST`, `GET` and `DELETE` on `/mcp`. */
	handle(
		c: Context,
		publicUrl: string,
		tokenLimit: RateLimiter,
		/** Counts a Bearer request that was refused 401; throws `rate_limited` past the per-IP limit. */
		onBadBearer?: () => void,
	): Promise<Response>;
	/** Open sessions. */
	size(): number;
	/** The person's recent sessions in a workspace, for "Probar conexión" (in memory only). */
	connections(userId: string, workspaceId: string): RecentSession[];
	/** Closes idle sessions and those whose token stopped being valid. */
	sweep(): Promise<void>;
	/** Starts the periodic sweep (no timers until then, so tests stay deterministic). */
	start(): void;
	/**
	 * Refuses new requests, lets those waiting be answered (until the drain's
	 * bound), then answers 503 to what is left and closes every session. Call
	 * before `server.close()`: open streams would hold it.
	 */
	stop(): Promise<void>;
};

export type McpOptions = {
	ctx: Ctx;
	/** `OCICAT_TIMEZONE`: the zone whose calendar day is "today" for tools (default `UTC`). */
	timeZone?: string;
	/** The extension host: its tools, followed live, its `beforeTool` and the server's name. */
	extensions?: ToolHost;
	/** Shutdown's switch and the count of work in flight, the app's. */
	intake?: Intake;
	idleMs?: number;
	maxPerToken?: number;
};

const rpcError = (status: number, code: number, message: string): Response =>
	Response.json(
		{ jsonrpc: "2.0", error: { code, message }, id: null },
		{ status },
	);

/** Whether a parsed JSON-RPC body is a single `tools/call` of `name`. */
function callsTool(body: unknown, name: string): boolean {
	if (typeof body !== "object" || body === null || Array.isArray(body))
		return false;
	const b = body as { method?: unknown; params?: { name?: unknown } };
	return b.method === "tools/call" && b.params?.name === name;
}

/** The language of the token's owner, English when they cannot be read. */
async function ownerLocale(ctx: Ctx, actor: Actor): Promise<McpLocale> {
	try {
		return await localeOf(ctx, actor);
	} catch {
		return DEFAULT_LOCALE;
	}
}

export function createMcp(options: McpOptions): Mcp {
	const { ctx, extensions } = options;
	const sessions = createSessions(ctx, {
		...(options.idleMs ? { idleMs: options.idleMs } : {}),
		...(options.maxPerToken ? { maxPerToken: options.maxPerToken } : {}),
	});
	// Keys are session ids and token ids, never more than the tokens can open:
	// once full, a new one passes uncounted rather than refusing every token.
	const limiter = createRateLimiter({
		limit: TOOL_CALLS_PER_MIN,
		windowMs: 60_000,
		whenFull: "admit",
		now: () => ctx.now(),
	});
	const tokenLimiter = createRateLimiter({
		limit: TOOL_CALLS_PER_TOKEN_PER_MIN,
		windowMs: 60_000,
		whenFull: "admit",
		now: () => ctx.now(),
	});
	// `ctx.bus` is read at call time: the live hub replaces it after this is built.
	const recent: RecentSessions = createRecentSessions({
		now: () => ctx.now(),
		onChange: (userId, workspaceId, at) =>
			ctx.bus.publish([
				{ event: { type: "mcp", workspaceId, at }, to: userId },
			]),
	});
	let timer: ReturnType<typeof setInterval> | null = null;
	let stopping = false;
	const intake = options.intake ?? createIntake();
	/** Released by `stop()`: nobody waits for an answer past it. */
	const stopped = createLatch();
	const waiting = new Set<Promise<Response>>();
	// Every live session follows the extension, with `tools/list_changed`.
	const unwatch = extensions?.onChange(() => sessions.syncExtensionTools());

	const unauthorized = (
		c: Context,
		publicUrl: string,
		invalid: boolean,
	): Response =>
		errorIn(c, 401, "unauthenticated", unauthenticated().text, undefined, {
			"www-authenticate": `Bearer resource_metadata="${baseUrl(publicUrl)}/.well-known/oauth-protected-resource/mcp"${invalid ? ', error="invalid_token"' : ""}`,
		});

	/** One server per session (the SDK binds a server to one transport). */
	async function create(
		actor: Actor & { kind: "user" },
		prefix: string,
	): Promise<McpSession> {
		const token = actor.token;
		if (!token) throw new Error("an MCP session needs a token");
		const id = stripToTokenAlphabet(ctx.randomToken()).slice(0, 32);
		const server = new McpServer(
			{ name: extensions?.mcpName() ?? MCP_NAME, version: ctx.version },
			{ instructions: instructions(appNameOf(ctx)) },
		);
		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: () => id,
			enableJsonResponse: true,
			onsessionclosed: (sid) => {
				void sessions.close(sid);
			},
		});
		// Independent of the secret `Mcp-Session-Id`: this one is shown in the history.
		const agentSessionId = `${prefix}.mcp-${stripToTokenAlphabet(ctx.randomToken()).slice(0, 16)}`;
		const handles = registerTools(
			server,
			{
				ctx,
				limiter,
				sessionKey: id,
				tokenLimiter,
				timeZone: options.timeZone ?? "UTC",
				extensions,
				intake,
				onCall: (tool) =>
					recent.called(actor.userId, token.workspaceId, agentSessionId, tool),
			},
			token.scope,
		);
		registerPrompts(server);
		transport.onclose = () => {
			void sessions.close(id);
		};
		await server.connect(transport);
		answerCancelled(transport);
		return {
			id,
			agentSessionId,
			tokenId: token.id,
			prefix,
			userId: actor.userId,
			workspaceId: token.workspaceId,
			server,
			transport,
			// Only on a change: every enable/disable tells the client `tools/list_changed`.
			setDeleteAllowed: (allowed) => {
				const wanted = allowed && token.scope === "write";
				if (handles.delete.enabled === wanted) return;
				if (wanted) handles.delete.enable();
				else handles.delete.disable();
			},
			syncExtensionTools: handles.syncExtensionTools,
			closed: createLatch(),
			lastSeen: ctx.now(),
		};
	}

	/** Closes the sessions of a token that is known (hash matched) and no longer live. */
	async function closeIfDead(raw: string, prefix: string): Promise<void> {
		const record = await loadTokenByPrefix(ctx.db, prefix);
		if (
			record &&
			tokensEqual(record.token.hash, await ctx.sha256(raw)) &&
			!isLive(record, ctx.now())
		)
			await sessions.closeByPrefix(prefix);
	}

	/** `answer`, settled whatever happens: 503 once `stop()` lets go. */
	async function handle(...args: Parameters<typeof answer>): Promise<Response> {
		const closing = () => closingResponse(args[0], appNameOf(ctx));
		if (stopping) return closing();
		const settled = stopped.race(() => answer(...args), closing);
		waiting.add(settled);
		try {
			return await settled;
		} finally {
			waiting.delete(settled);
		}
	}

	async function answer(
		c: Context,
		publicUrl: string,
		tokenLimit: RateLimiter,
		onBadBearer?: () => void,
	): Promise<Response> {
		const method = c.req.method;
		if (method !== "POST" && method !== "GET" && method !== "DELETE")
			return errorIn(
				c,
				405,
				"validation",
				{ es: "Método no permitido", en: "Method not allowed" },
				undefined,
				{ allow: "GET, POST, DELETE, OPTIONS" },
			);
		const header = c.req.header("authorization");
		if (
			header !== undefined &&
			/^Bearer\b/i.test(header) &&
			header.includes(",")
		)
			return errorIn(c, 400, "validation", ONE_AUTHORIZATION);
		const raw = bearerOf(header);
		if (raw === null) return unauthorized(c, publicUrl, false);
		if (getCookie(c, sessionCookieName(publicUrl)) !== undefined)
			return errorIn(c, 400, "validation", SESSION_OR_TOKEN);

		const found = await authenticateToken(ctx, raw, ctx.now(), { via: "mcp" });
		const prefix = parseToken(raw)?.prefix ?? "";
		if (found?.actor.kind !== "user" || !found.actor.token) {
			// A token that stopped working takes its open sessions with it, but only
			// when the secret matched: a prefix alone (it is public) closes nothing.
			if (prefix !== "") await closeIfDead(raw, prefix);
			onBadBearer?.();
			return unauthorized(c, publicUrl, true);
		}
		const base = found.actor;
		const token = base.token;
		if (!token) {
			onBadBearer?.();
			return unauthorized(c, publicUrl, true);
		}

		// The same 600 requests a minute per token as the REST API (429 + Retry-After).
		tokenLimit.hit(token.id);

		const sid = c.req.header("mcp-session-id");
		let body: unknown;
		if (method === "POST") {
			const bytes = await readBytes(c, BODY_MAX_BYTES);
			try {
				body = JSON.parse(new TextDecoder().decode(bytes));
			} catch {
				return rpcError(400, -32700, "Parse error: the body is not valid JSON");
			}
		}

		let session: McpSession | undefined;
		let fresh = false;
		if (sid !== undefined) {
			session = sessions.get(sid);
			// A session id works only for the token that made it.
			if (!session || session.tokenId !== token.id)
				return rpcError(404, -32001, "Session not found");
		} else if (method === "POST" && isInitializeRequest(body)) {
			session = await create(base, prefix);
			await sessions.add(session);
			// The extension may have changed since `create` read its tools.
			session.syncExtensionTools();
			fresh = true;
		} else {
			return rpcError(
				400,
				-32000,
				"Bad Request: send initialize first and then the Mcp-Session-Id header",
			);
		}
		session.lastSeen = ctx.now();

		// A read token that calls a write tool (hidden from its list) is told why.
		if (
			token.scope === "read" &&
			typeof body === "object" &&
			body !== null &&
			!Array.isArray(body) &&
			(body as { method?: unknown }).method === "tools/call" &&
			isWriteTool(
				String((body as { params?: { name?: unknown } }).params?.name),
				extensions,
			)
		) {
			const locale = await ownerLocale(ctx, base);
			return Response.json({
				jsonrpc: "2.0",
				id: (body as { id?: unknown }).id ?? null,
				result: failure(errorText(readOnlyToken(), locale, appNameOf(ctx))),
			});
		}

		// What this call is, as the services see it: the session groups its changes in the history.
		const clientName =
			token.clientName ??
			cleanClientName(
				body !== undefined && isInitializeRequest(body)
					? (body.params.clientInfo?.name as string | undefined)
					: session.server.server.getClientVersion()?.name,
			);
		const actor: Actor = {
			...base,
			via: "mcp",
			agentSessionId: session.agentSessionId,
			token: { ...token, clientName },
		};
		// A new session shows in "Probar conexión" as soon as it says hello.
		if (fresh)
			recent.started(
				actor.userId,
				token.workspaceId,
				session.agentSessionId,
				clientName,
			);
		let deleteAllowed = true;
		try {
			const ws = await getWorkspace(ctx, actor, token.workspaceId);
			deleteAllowed = ws.mcpAllowDelete === true;
			session.setDeleteAllowed(deleteAllowed);
		} catch {
			ctx.log.warn("could not read the workspace for an MCP request");
		}
		// The SDK answers a call to a disabled tool in English: say it in the person's language.
		if (!deleteAllowed && callsTool(body, "delete_issue")) {
			const locale = await ownerLocale(ctx, base);
			return Response.json({
				jsonrpc: "2.0",
				id: (body as { id?: unknown }).id ?? null,
				result: failure(errorText(deleteNotAllowed(), locale, appNameOf(ctx))),
			});
		}
		const { transport, closed } = session;
		const passOn = () =>
			transport.handleRequest(c.req.raw, {
				...(body !== undefined ? { parsedBody: body } : {}),
				authInfo: {
					token: "",
					clientId: token.id,
					scopes: [token.scope],
					extra: { actor },
				},
			});
		// Only a POST waits for answers (a GET is a stream, a DELETE closes the session itself).
		const res = await (method === "POST"
			? closed.race(passOn, () =>
					rpcError(
						404,
						-32001,
						"Session closed before it answered. Check whether the change was made before repeating it.",
					),
				)
			: passOn());
		if (fresh && res.status >= 400) await sessions.close(session.id);
		return res;
	}

	return {
		handle,
		size: () => sessions.size(),
		connections: (userId, workspaceId) => recent.list(userId, workspaceId),
		sweep: () => sessions.sweep(),
		start() {
			if (timer) return;
			timer = setInterval(() => {
				sessions.sweep().catch(() => ctx.log.warn("MCP session sweep failed"));
			}, SWEEP_EVERY_MS);
			timer.unref();
		},
		async stop() {
			stopping = true;
			unwatch?.();
			if (timer) clearInterval(timer);
			timer = null;
			// What is in flight keeps its answer: a module's hung call is abandoned
			// at the drain's bound and says so. Past it, nobody keeps waiting.
			let bound: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([
				Promise.allSettled([...waiting]),
				new Promise((resolve) => {
					bound = setTimeout(resolve, intake.drainLeft() + STOP_MARGIN_MS);
				}),
			]);
			clearTimeout(bound);
			stopped.release();
			await sessions.closeAll();
		},
	};
}
