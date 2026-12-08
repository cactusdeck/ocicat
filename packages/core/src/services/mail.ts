import { DEFAULT_LOCALE, type Locale } from "@cactusdeck/pulso-shared";
import type { Ctx, Mailer, MailMessage } from "../ctx";
import type { DbOrTx } from "../db/types";

// Core ships without DOM/Node typings; timers exist in every runtime we target.
declare function setTimeout(fn: () => void, ms: number): unknown;
declare function clearTimeout(handle: unknown): void;

/** How long a mail that someone waits for (an invitation, a verification link) may take. */
const MAIL_TIMEOUT_MS = 10_000;

export const escapeHtml = (s: string): string =>
	s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

/** The language a mail is written in: a person's `users.locale`, English when it names neither. */
export const mailLocale = (locale: string | null | undefined): Locale =>
	locale === "es" || locale === "en" ? locale : DEFAULT_LOCALE;

/**
 * The one test of "this installation sends mail": a mailer with a
 * configuration in force. No network, so it may run inside a transaction:
 * then pass its `tx` as `db`, so the read goes through the transaction and
 * not through another connection (PGlite, with one, would wait forever).
 */
export async function mailReady(
	ctx: Pick<Ctx, "mailer">,
	db?: DbOrTx,
): Promise<boolean> {
	return ctx.mailer ? await ctx.mailer.ready(db) : false;
}

/**
 * Sends `msg` and waits at most 10 s: a server that never answers is a
 * failure, not a request that hangs. Rejects on failure or timeout; callers
 * that must not fail catch it. Never inside a transaction.
 */
export async function sendMailWithin(
	mailer: Mailer,
	msg: MailMessage,
): Promise<void> {
	let timer: unknown;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error("mail timeout")),
			MAIL_TIMEOUT_MS,
		);
	});
	try {
		await Promise.race([mailer.send(msg), timeout]);
	} finally {
		clearTimeout(timer);
	}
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
