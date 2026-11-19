import type { Ctx } from "../ctx";

// Ids that sort in write order: rows written in the same millisecond (one
// service call often writes several) must still list in a stable order. The
// counter only grows within the process; a restart always lands in a later
// millisecond, and `createdAt` is compared before the id.
let sequence = 0;

/** A fresh id that sorts after every id this process made before it. */
export function newOrderedId(ctx: Pick<Ctx, "newId">): string {
	sequence += 1;
	return `${sequence.toString(36).padStart(10, "0")}-${ctx.newId()}`;
}
