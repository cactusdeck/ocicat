import {
	createRateLimiter,
	type RateLimiter,
	type WhenFull,
} from "../rateLimit";

const WINDOW_MS = 15 * 60 * 1000;

/**
 * Every limiter holds at most 50,000 keys and never drops a live one. Once
 * full, attempt counters refuse new keys (whoever fills the map cannot reset
 * a counter that way); the few that only share out load (`token`,
 * `publicLink`, `unsubscribe`, `upload`) let them through uncounted.
 */
export type Limits = {
	/** Failed logins per (email + IP). */
	login: RateLimiter;
	/**
	 * Failed logins per IP, whatever the email: 100 every 15 minutes. Counted up
	 * front and given back on success, so it only counts failures; it keeps one
	 * address from trying many accounts or filling the `login` map.
	 */
	loginIp: RateLimiter;
	/**
	 * Failed logins per account, whatever the address: 30 every 5 minutes, so a
	 * guess spread over many addresses slows down. Short, so whoever sets it
	 * off locks the owner out for minutes at most; one address alone cannot
	 * (its own limit is 5).
	 */
	loginAccount: RateLimiter;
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
	/**
	 * Dynamic client registrations per network (`networkOf`): 60 an hour, so a
	 * block of addresses cannot fill the installation's clients.
	 */
	registerNetwork: RateLimiter;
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
	const make = (limit: number, whenFull?: WhenFull) =>
		createRateLimiter({
			limit,
			windowMs: WINDOW_MS,
			...(whenFull ? { whenFull } : {}),
			...(now ? { now } : {}),
		});
	return {
		login: make(5),
		loginIp: make(100),
		loginAccount: createRateLimiter({
			limit: 30,
			windowMs: 5 * 60 * 1000,
			...(now ? { now } : {}),
		}),
		resetRequest: make(5),
		resetConfirm: make(10),
		invitation: make(30),
		setup: make(10),
		passwordChange: make(5),
		oauth: make(30),
		mailTest: make(5),
		verifyConfirm: make(10),
		unsubscribe: make(60, "admit"),
		publicLink: make(600, "admit"),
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
		registerNetwork: createRateLimiter({
			limit: 60,
			windowMs: 60 * 60 * 1000,
			...(now ? { now } : {}),
		}),
		token: createRateLimiter({
			limit: 600,
			windowMs: 60 * 1000,
			whenFull: "admit",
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
			whenFull: "admit",
			...(now ? { now } : {}),
		}),
	};
}

/**
 * The network around a `clientIp` key: the /24 of an IPv4 address, the /48 of
 * an IPv6 /64 (what one site is usually given). Anything else stays as is.
 */
export function networkOf(ip: string): string {
	const v4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(ip);
	if (v4) return `${v4[1]}.0/24`;
	const v6 =
		/^([0-9a-f]{1,4}:[0-9a-f]{1,4}:[0-9a-f]{1,4}):[0-9a-f]{1,4}::\/64$/.exec(
			ip,
		);
	if (v6) return `${v6[1]}::/48`;
	return ip;
}
