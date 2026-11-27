import { createRateLimiter, type RateLimiter } from "../rateLimit";

const WINDOW_MS = 15 * 60 * 1000;

export type Limits = {
	/** Failed logins per (email + IP). */
	login: RateLimiter;
	resetRequest: RateLimiter;
	resetConfirm: RateLimiter;
	/** Invitation preview and accept by token. */
	invitation: RateLimiter;
	setup: RateLimiter;
	/** Password-change attempts per user id. */
	passwordChange: RateLimiter;
	/** Google/GitHub sign-in start and callback, per IP. */
	oauth: RateLimiter;
	/** Attachment uploads per user id. */
	upload: RateLimiter;
	/** Dynamic client registrations per IP: 20 an hour. */
	register: RateLimiter;
	/** Requests per token id (Bearer): 600 a minute. */
	token: RateLimiter;
	/** Bearer requests answered 401 per IP: 60 a minute (cookie 401s never count). */
	badBearer: RateLimiter;
	/** Test mails per admin: 5 every 15 minutes. */
	mailTest: RateLimiter;
	/** Verification links asked for, per `user:<id>`: 5 an hour. */
	verifyRequest: RateLimiter;
	/**
	 * Verification links asked for, per IP: 20 an hour (an office behind one
	 * address holds several people).
	 */
	verifyRequestIp: RateLimiter;
	/** Verification links followed, per IP: 10 every 15 minutes. */
	verifyConfirm: RateLimiter;
	/**
	 * Unsubscribe links followed, per IP: 60 every 15 minutes. Generous: a mail
	 * provider posts the one-click unsubscribes of many people from one address.
	 */
	unsubscribe: RateLimiter;
	/**
	 * GitHub event posts refused (404, 413) per IP: 60 a minute. Only refusals
	 * count: GitHub posts from shared addresses, and a signed delivery is never
	 * limited.
	 */
	githubHook: RateLimiter;
	/**
	 * Public board reads through a live link, per IP: 600 every 15 minutes
	 * (a page polls once a minute; an office behind one address holds many).
	 */
	publicLink: RateLimiter;
	/** Public board links that open nothing (unknown, malformed, revoked), per IP: 30 every 15 minutes. */
	publicLinkMiss: RateLimiter;
};

export function createLimits(now?: () => number): Limits {
	const make = (limit: number) =>
		createRateLimiter({ limit, windowMs: WINDOW_MS, ...(now ? { now } : {}) });
	return {
		login: make(5),
		resetRequest: make(5),
		resetConfirm: make(10),
		invitation: make(30),
		setup: make(10),
		passwordChange: make(5),
		oauth: make(30),
		mailTest: make(5),
		verifyConfirm: make(10),
		unsubscribe: make(60),
		publicLink: make(600),
		publicLinkMiss: make(30),
		verifyRequest: createRateLimiter({
			limit: 5,
			windowMs: 60 * 60 * 1000,
			...(now ? { now } : {}),
		}),
		verifyRequestIp: createRateLimiter({
			limit: 20,
			windowMs: 60 * 60 * 1000,
			...(now ? { now } : {}),
		}),
		register: createRateLimiter({
			limit: 20,
			windowMs: 60 * 60 * 1000,
			...(now ? { now } : {}),
		}),
		token: createRateLimiter({
			limit: 600,
			windowMs: 60 * 1000,
			...(now ? { now } : {}),
		}),
		badBearer: createRateLimiter({
			limit: 60,
			windowMs: 60 * 1000,
			...(now ? { now } : {}),
		}),
		githubHook: createRateLimiter({
			limit: 60,
			windowMs: 60 * 1000,
			...(now ? { now } : {}),
		}),
		upload: createRateLimiter({
			limit: 60,
			windowMs: 60 * 60 * 1000,
			...(now ? { now } : {}),
		}),
	};
}
