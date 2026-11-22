import type { AdminEvent } from "@cactusdeck/pulso-shared";
import type { Actor, Ctx } from "../ctx";
import type { Tx } from "../db/types";
import { queueAfterCommitListeners, txCtx } from "../extensions";

/** Keys that would carry a secret; `data` holds ids, names and plain values only. */
const SECRET_KEY = /token|secret|password|hash/i;

/**
 * Tells the extension listeners (`ctx.hooks.adminEvents`) what an
 * administration service just did, inside its transaction `tx`, and queues
 * the `afterCommit` listeners. Pulso keeps no record of its own; without an
 * extension this costs nothing. A listener that throws rolls the change back.
 * A `data` key that looks like a secret is a programming error and throws.
 */
export async function recordAdminEvent(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	event: AdminEvent,
): Promise<void> {
	for (const key of Object.keys(event.data))
		if (SECRET_KEY.test(key))
			throw new Error(`admin event ${event.kind}: "${key}" may not be sent`);
	// Read once: an extension swaps these lists, never edits them in place.
	const { adminEvents: listeners, afterCommit } = ctx.hooks;
	if (listeners.length > 0) {
		const args = { ctx: txCtx(ctx, tx), tx, actor, event };
		for (const listener of listeners) await listener(args);
	}
	queueAfterCommitListeners(ctx, tx, afterCommit, {
		kind: "admin",
		event,
		actor,
	});
}
