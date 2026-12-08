import { PulsoError, type Text } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { workspaces } from "../db/schema";
import type { DbOrTx, Tx } from "../db/types";
import type { ExtensionHooks } from "../extensions";
import { recordAdminEvent } from "./adminEvents";

// The token write pause. An extension may leave a workspace's token writes
// paused for as long as it is not the active one: its id is kept on the
// workspace (`token_write_guard`) with whose tokens it reaches
// (`token_write_guard_who`). `can` reads it for a token's write actions only
// (`policy.ts`), once per call through the access memo. A cookie session never
// reads it, and without a pause nothing changes.

/** A workspace's pause: set by `extensionId`, reaching agent members' tokens or every token. */
export type TokenWriteGuard = { extensionId: string; who: "agents" | "all" };

export const TOKEN_WRITES_PAUSED: Text = {
	es: "Las escrituras con token están en pausa en este espacio: falta la extensión que las controla. Un admin puede reanudarlas en Ajustes → Agentes y MCP.",
	en: "Token writes are paused in this workspace: the extension that controls them is missing. An admin can resume them in Settings → Agents and MCP.",
};

/** `details.reason` of the refusal, for the clients that say it in their own words. */
export const TOKEN_WRITES_PAUSED_REASON = "token_writes_paused";

/** What `assertCan` throws for a token write the pause stops. */
export const tokenWritesPausedError = () =>
	new PulsoError("forbidden", TOKEN_WRITES_PAUSED, {
		reason: TOKEN_WRITES_PAUSED_REASON,
	});

/** The pause as stored, or null. */
export function guardOf(row: {
	tokenWriteGuard: string | null;
	tokenWriteGuardWho: string | null;
}): TokenWriteGuard | null {
	if (row.tokenWriteGuard === null) return null;
	return {
		extensionId: row.tokenWriteGuard,
		// Anything but `agents` reaches every token: a pause never opens more than it says.
		who: row.tokenWriteGuardWho === "agents" ? "agents" : "all",
	};
}

/** The workspace's pause (one query), or null; an unknown workspace has none. */
export async function readTokenWriteGuard(
	db: DbOrTx,
	workspaceId: string,
): Promise<TokenWriteGuard | null> {
	const [row] = await db
		.select({
			tokenWriteGuard: workspaces.tokenWriteGuard,
			tokenWriteGuardWho: workspaces.tokenWriteGuardWho,
		})
		.from(workspaces)
		.where(eq(workspaces.id, workspaceId))
		.limit(1);
	return row ? guardOf(row) : null;
}

/** Whether `guard` is in force (its extension is not the active one). */
export const guardAway = (
	guard: TokenWriteGuard | null,
	hooks: Pick<ExtensionHooks, "extensionId">,
): guard is TokenWriteGuard =>
	guard !== null && hooks.extensionId !== guard.extensionId;

/** Whether `guard` stops the tokens of a user of kind `userKind` now. */
export const pauseReaches = (
	guard: TokenWriteGuard | null,
	hooks: Pick<ExtensionHooks, "extensionId">,
	userKind: "person" | "agent",
): boolean =>
	guardAway(guard, hooks) && (guard.who === "all" || userKind === "agent");

/** Whether the tokens of a `userKind` user are paused in the workspace now (one query). */
export async function tokenWritesPaused(
	db: DbOrTx,
	hooks: Pick<ExtensionHooks, "extensionId">,
	workspaceId: string,
	userKind: "person" | "agent",
): Promise<boolean> {
	return pauseReaches(
		await readTokenWriteGuard(db, workspaceId),
		hooks,
		userKind,
	);
}

/**
 * Sets (or with `null` lifts) the workspace's pause inside `tx`, both columns
 * at once, and tells the listeners `settings.changed` with `data.writePause`
 * (`who`, or null); with the value it already has, nothing at all. Who may do it is the caller's to check: the active
 * extension through `host.workspaces.guardTokenWrites`, or
 * `liftTokenWriteGuard`.
 */
export async function setTokenWriteGuard(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	workspaceId: string,
	guard: TokenWriteGuard | null,
): Promise<void> {
	const [ws] = await tx
		.select({
			tokenWriteGuard: workspaces.tokenWriteGuard,
			tokenWriteGuardWho: workspaces.tokenWriteGuardWho,
		})
		.from(workspaces)
		.where(eq(workspaces.id, workspaceId))
		.limit(1);
	if (!ws)
		throw new PulsoError("not_found", {
			es: "No encontramos ese espacio de trabajo",
			en: "We could not find that workspace",
		});
	// Already so (an extension may set it on every save of its settings): nothing to write or tell.
	const now = guardOf(ws);
	if (now?.extensionId === guard?.extensionId && now?.who === guard?.who)
		return;
	await tx
		.update(workspaces)
		.set({
			tokenWriteGuard: guard?.extensionId ?? null,
			tokenWriteGuardWho: guard?.who ?? null,
		})
		.where(eq(workspaces.id, workspaceId));
	await recordAdminEvent(ctx, tx, actor, {
		kind: "settings.changed",
		workspaceId,
		projectId: null,
		targetId: workspaceId,
		data: { writePause: guard?.who ?? null },
	});
}
