import type { Ctx } from "../ctx";

export const escapeHtml = (s: string): string =>
	s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

/**
 * The one test of "this installation sends mail": a mailer with a
 * configuration in force. No network, so it may run inside a transaction.
 */
export async function mailReady(ctx: Pick<Ctx, "mailer">): Promise<boolean> {
	return ctx.mailer ? await ctx.mailer.ready() : false;
}

const MAIL_ERROR_MAX = 200;

/**
 * A mail error fit to keep or show: without the `user:password@` part of any
 * address (with or without a scheme), on one line, at most 200 characters.
 */
export function scrubMailError(message: string): string {
	return message
		.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1")
		.replace(/[^\s:/@]+:[^\s/@]*@/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, MAIL_ERROR_MAX);
}
