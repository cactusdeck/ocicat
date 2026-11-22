import { type Ctx, tokenStillValid } from "@cactusdeck/pulso-core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Latch } from "./settle";

/** Idle for this long and a session is closed. */
export const SESSION_IDLE_MS = 30 * 60_000;
/** Open sessions one token may have; the next one closes the oldest. */
export const MAX_SESSIONS_PER_TOKEN = 10;

export interface McpSession {
	/** The `Mcp-Session-Id` the client sends. */
	id: string;
	/** Stored on every event this session writes: `<token prefix>.mcp-<id>`. */
	agentSessionId: string;
	tokenId: string;
	/** The token's visible prefix: finds the sessions of a token that stopped being valid. */
	prefix: string;
	userId: string;
	workspaceId: string;
	server: McpServer;
	transport: WebStandardStreamableHTTPServerTransport;
	/** Turns `delete_issue` on or off with the workspace setting. */
	setDeleteAllowed(allowed: boolean): void;
	/** Follows the active extension's tools. */
	syncExtensionTools(): void;
	/** Released as the session closes: whoever waits for an answer gets one. */
	closed: Latch;
	lastSeen: number;
}

export interface Sessions {
	get(id: string): McpSession | undefined;
	add(session: McpSession): Promise<void>;
	/** Closes and forgets a session (idempotent). */
	close(id: string): Promise<void>;
	closeByPrefix(prefix: string): Promise<void>;
	/** Closes idle sessions and those whose token or person stopped being valid. */
	sweep(): Promise<void>;
	closeAll(): Promise<void>;
	/** Every live session follows the active extension's tools. */
	syncExtensionTools(): void;
	size(): number;
}

export function createSessions(
	ctx: Ctx,
	opts: { idleMs?: number; maxPerToken?: number } = {},
): Sessions {
	const idleMs = opts.idleMs ?? SESSION_IDLE_MS;
	const maxPerToken = opts.maxPerToken ?? MAX_SESSIONS_PER_TOKEN;
	const live = new Map<string, McpSession>();

	async function close(id: string): Promise<void> {
		const s = live.get(id);
		if (!s) return;
		live.delete(id);
		// First: the SDK never answers what is still waiting on a closed session.
		s.closed.release();
		// Closing the server closes its transport and ends any open stream.
		await s.server.close().catch(() => {});
	}

	return {
		get: (id) => live.get(id),
		async add(session) {
			const same = [...live.values()].filter(
				(s) => s.tokenId === session.tokenId,
			);
			if (same.length >= maxPerToken) {
				same.sort((a, b) => a.lastSeen - b.lastSeen);
				for (const old of same.slice(0, same.length - maxPerToken + 1))
					await close(old.id);
			}
			live.set(session.id, session);
		},
		close,
		async closeByPrefix(prefix) {
			for (const s of [...live.values()])
				if (s.prefix === prefix) await close(s.id);
		},
		async sweep() {
			const now = ctx.now();
			for (const s of [...live.values()]) {
				if (now - s.lastSeen > idleMs) {
					await close(s.id);
					continue;
				}
				try {
					if (!(await tokenStillValid(ctx, s.tokenId, s.userId)))
						await close(s.id);
				} catch {
					ctx.log.warn("could not re-check an MCP session's token");
				}
			}
		},
		async closeAll() {
			await Promise.all([...live.keys()].map((id) => close(id)));
		},
		syncExtensionTools() {
			for (const s of live.values())
				try {
					s.syncExtensionTools();
				} catch {
					ctx.log.warn("could not update an MCP session's extension tools");
				}
		},
		size: () => live.size,
	};
}
