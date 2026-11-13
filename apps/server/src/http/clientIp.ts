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

/** The IPv4 form of `h` when it is an IPv4-mapped IPv6 address. */
function mappedV4(h: number[]): number[] | null {
	if (!(h.slice(0, 5).every((v) => v === 0) && h[5] === 0xffff)) return null;
	const [a = 0, b = 0] = [h[6] ?? 0, h[7] ?? 0];
	return [a >> 8, a & 255, b >> 8, b & 255];
}

function isPrivateV4([a = 0, b = 0]: number[]): boolean {
	return (
		a === 10 ||
		a === 127 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168)
	);
}

/**
 * Whether the socket peer is loopback or a private address (10/8, 172.16/12,
 * 192.168/16, 127/8, ::1, fc00::/7, and IPv4-mapped forms of those): the
 * addresses a reverse proxy on the same host or network connects from.
 */
function isPrivatePeer(raw: string | undefined): boolean {
	const text = raw?.trim();
	if (!text || text.length > 45) return false;
	const version = isIP(text);
	if (version === 4) return isPrivateV4(text.split(".").map(Number));
	if (version !== 6) return false;
	const h = hextets(text);
	if (!h) return false;
	const v4 = mappedV4(h);
	if (v4) return isPrivateV4(v4);
	const isLoopback = h.slice(0, 7).every((v) => v === 0) && h[7] === 1;
	return isLoopback || ((h[0] ?? 0) & 0xfe00) === 0xfc00;
}

/**
 * `true`: always read `X-Forwarded-For`. `false`: never. `"auto"` (the
 * default): only when the socket peer is loopback or private, which is how
 * every single-proxy setup reaches the server.
 */
export type TrustProxy = boolean | "auto";

/**
 * The caller's address for rate limiting, always a validated IP key.
 *
 * Behind a trusted proxy it is the RIGHT-MOST `X-Forwarded-For` entry: that is
 * the hop the single trusted proxy appended itself, so the client cannot
 * choose it. Everything to its left is client-supplied and is ignored. If the
 * header is missing or that entry is not an IP, or no proxy is trusted, the
 * socket address is used. No other header is ever consulted.
 */
export function clientIp(c: Context, trustProxy: TrustProxy): string {
	const env = c.env as (NodeBindings & { server?: NodeBindings }) | undefined;
	const bindings = env?.server ?? env;
	const peer = bindings?.incoming?.socket?.remoteAddress;
	const trusted = trustProxy === "auto" ? isPrivatePeer(peer) : trustProxy;
	if (trusted) {
		const header = c.req.header("x-forwarded-for");
		if (header) {
			const key = ipKey(header.split(",").at(-1));
			if (key) return key;
		}
	}
	return ipKey(peer) ?? "unknown";
}
