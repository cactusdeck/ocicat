import { isIP } from "node:net";
import type { Context } from "hono";

type NodeBindings = { incoming?: { socket?: { remoteAddress?: string } } };

/** Expands an IPv6 literal into its 8 hextet values, or null. */
function hextets(addr: string): number[] | null {
	let text = addr.toLowerCase();
	const dotted = text.lastIndexOf(":") + 1;
	if (text.slice(dotted).includes(".")) {
		const parts = text.slice(dotted).split(".").map(Number);
		const [a = 0, b = 0, c = 0, d = 0] = parts;
		text = `${text.slice(0, dotted)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const [head = "", tail, extra] = text.split("::");
	if (extra !== undefined) return null;
	const left = head === "" ? [] : head.split(":");
	const right = tail === undefined || tail === "" ? [] : tail.split(":");
	const missing = 8 - left.length - right.length;
	if (tail === undefined ? missing !== 0 : missing < 0) return null;
	const all = [
		...left,
		...Array(tail === undefined ? 0 : missing).fill("0"),
		...right,
	];
	const values = all.map((h) => Number.parseInt(h, 16));
	return values.length === 8 && values.every((v) => v >= 0 && v <= 0xffff)
		? values
		: null;
}

/**
 * A validated rate-limit key for `raw`, or null when it is not an IP literal.
 * IPv4 is kept as is; IPv4-mapped IPv6 is unmapped; other IPv6 addresses are
 * reduced to their /64 prefix, since one subscriber controls a whole /64.
 */
function ipKey(raw: string | undefined): string | null {
	const text = raw?.trim();
	if (!text || text.length > 45) return null;
	const version = isIP(text);
	if (version === 4) return text;
	if (version !== 6) return null;
	const h = hextets(text);
	if (!h) return null;
	if (h.slice(0, 5).every((v) => v === 0) && h[5] === 0xffff) {
		return `${(h[6] ?? 0) >> 8}.${(h[6] ?? 0) & 255}.${(h[7] ?? 0) >> 8}.${(h[7] ?? 0) & 255}`;
	}
	return `${h
		.slice(0, 4)
		.map((v) => v.toString(16))
		.join(":")}::/64`;
}

/**
 * The caller's address for rate limiting, always a validated IP key.
 *
 * Behind a trusted proxy (`trustProxy`) it is the RIGHT-MOST `X-Forwarded-For`
 * entry: that is the hop the single trusted proxy appended itself, so the
 * client cannot choose it. Everything to its left is client-supplied and is
 * ignored. If the header is missing or that entry is not an IP, or no proxy is
 * trusted, the socket address is used. No other header is ever consulted.
 */
export function clientIp(c: Context, trustProxy: boolean): string {
	if (trustProxy) {
		const header = c.req.header("x-forwarded-for");
		if (header) {
			const key = ipKey(header.split(",").at(-1));
			if (key) return key;
		}
	}
	const env = c.env as (NodeBindings & { server?: NodeBindings }) | undefined;
	const bindings = env?.server ?? env;
	return ipKey(bindings?.incoming?.socket?.remoteAddress) ?? "unknown";
}
