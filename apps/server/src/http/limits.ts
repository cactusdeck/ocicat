import {
	createRateLimiter,
	createSlotLimiter,
	type RateLimiter,
	type SlotLimiter,
	type WhenFull,
} from "../rateLimit";
import { createKnownLogins, type KnownLogins } from "./knownLogins";

const WINDOW_MS = 15 * 60 * 1000;

/**
 * Every limiter holds at most 50,000 keys. Those keyed by address (and
 * `login`) know each key's network (`networkOf`): one network holds at most
 * 1,000 keys in each, and past that only that network is refused (or, for
 * `publicLink`, `unsubscribe` and `login`, let through uncounted: a `login`
 * pair is then counted by `loginAccount`). No single network can fill a limiter or
 * reset its own counters; when many fill one together, the network with the
 * most keys gives up its oldest, so a network with few keys is never locked
 * out. That eviction drops live per-address counters: whoever fills a limiter
 * from many networks (50 or more) can reset counters of its own addresses that
 * way. `loginAccount` is never evicted (a fixed table, `createSlotLimiter`),
 * so it still bounds a guess against one account from the networks that
 * account has not signed in from, and every attempt whose `login` pair could
 * not be counted. Those keyed by user or token id (`token`,
 * `upload`, `passwordChange`, `mailTest`, `verifyRequest`) cannot be
 * multiplied by a stranger.
 */
export type Limits = {
	/**
	 * Failed logins per (email + IP): 5 every 15 minutes. When its network is
	 * past its share, a new pair is let through uncounted and `loginAccount`
	 * counts the attempt instead, even from a network the account signed in
	 * from: someone sharing that network cannot guess past both limits, and
	 * the owner's attempts there are not refused for the network's sake.
	 */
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
	 * (its own limit is 5). Networks in `loginKnown` are exempt, except for
	 * attempts whose `login` pair could not be counted. A fixed table of 65,536
	 * counters: no number of other accounts or networks resets one (two
	 * accounts that share a counter by chance just share the limit).
	 */
	loginAccount: SlotLimiter;
	/**
	 * The networks each account signed in from in the last 30 days: those are
	 * exempt from `loginAccount` (they keep the per-address limits), so a
	 * stranger who sets it off cannot keep the owner out.
	 */
	loginKnown: KnownLogins;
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
	const clock = now ? { now } : {};
	/** Keyed by address: grouped by its network. */
	const byIp = (limit: number, windowMs = WINDOW_MS, whenFull?: WhenFull) =>
		createRateLimiter({
			limit,
			windowMs,
			groupOf: networkOf,
			...(whenFull ? { whenFull } : {}),
			...clock,
		});
	/** Keyed by user or token id. */
	const byId = (limit: number, windowMs = WINDOW_MS, whenFull?: WhenFull) =>
		createRateLimiter({
			limit,
			windowMs,
			...(whenFull ? { whenFull } : {}),
			...clock,
		});
	const HOUR = 60 * 60 * 1000;
	const MINUTE = 60 * 1000;
	return {
		// `<email hash>|<address>`: grouped by the address's network.
		login: createRateLimiter({
			limit: 5,
			windowMs: WINDOW_MS,
			groupOf: (key) => networkOf(key.slice(key.lastIndexOf("|") + 1)),
			whenFull: "admit",
			...clock,
		}),
		loginIp: byIp(100),
		loginAccount: createSlotLimiter({
			limit: 30,
			windowMs: 5 * MINUTE,
			...clock,
		}),
		loginKnown: createKnownLogins({ ttlMs: 30 * 24 * HOUR, ...clock }),
		resetRequest: byIp(5),
		resetConfirm: byIp(10),
		invitation: byIp(30),
		setup: byIp(10),
		passwordChange: byId(5),
		oauth: byIp(30),
		mailTest: byId(5),
		verifyConfirm: byIp(10),
		unsubscribe: byIp(60, WINDOW_MS, "admit"),
		publicLink: byIp(600, WINDOW_MS, "admit"),
		publicLinkMiss: byIp(30),
		verifyRequest: byId(5, HOUR),
		verifyRequestIp: byIp(20, HOUR),
		register: byIp(20, HOUR),
		registerNetwork: byIp(60, HOUR),
		token: byId(600, MINUTE, "admit"),
		badBearer: byIp(60, MINUTE),
		githubHook: byIp(60, MINUTE),
		upload: byId(60, HOUR, "admit"),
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
