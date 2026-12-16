/**
 * Pure IP address classification, used to decide where a webhook may connect.
 * No Node imports: parsing is done here so the same table runs anywhere.
 *
 * - `public`: any other host on the internet.
 * - `private`: loopback, RFC 1918, carrier-grade NAT and unique-local; only
 *   allowed when the admin marks the webhook as "local network".
 * - `blocked`: never allowed (link-local and cloud metadata, multicast,
 *   broadcast, unspecified, reserved, benchmarking, documentation, Teredo,
 *   SIIT, local-use NAT64, site-local, or text that is not an address).
 *
 * An IPv6 address that could carry an internal IPv4 the way a NAT64 prefix
 * does (RFC 6052) is classified as that IPv4 when it is stricter.
 */
export type AddressClass = "public" | "private" | "blocked";

export type ParsedAddress =
	| { family: 4; bytes: number[] }
	| { family: 6; bytes: number[] };

const STRICT_V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseV4Number(part: string): number | null {
	if (part === "") return null;
	if (/^0[xX][0-9a-fA-F]+$/.test(part)) return Number.parseInt(part, 16);
	if (/^0[0-7]+$/.test(part)) return Number.parseInt(part, 8);
	if (/^(0|[1-9]\d*)$/.test(part)) return Number.parseInt(part, 10);
	return null;
}

/** inet_aton forms: `a.b.c.d`, `a.b.c`, `a.b`, `a`, each part decimal, octal (`0177`) or hex (`0x7f`). */
function parseV4(text: string): number[] | null {
	const parts = text.split(".");
	if (parts.length > 4) return null;
	const nums = parts.map(parseV4Number);
	if (nums.some((n) => n === null)) return null;
	const values = nums as number[];
	const last = values[values.length - 1] as number;
	const head = values.slice(0, -1);
	if (head.some((n) => n > 255)) return null;
	const tailBytes = 4 - head.length;
	if (last >= 256 ** tailBytes) return null;
	const out = [...head];
	for (let i = tailBytes - 1; i >= 0; i--)
		out.push(Math.floor(last / 256 ** i) % 256);
	return out;
}

function parseStrictV4(text: string): number[] | null {
	const m = STRICT_V4.exec(text);
	if (!m) return null;
	const bytes = m.slice(1).map(Number);
	return bytes.every((b) => b <= 255) ? bytes : null;
}

function parseV6(raw: string): number[] | null {
	let text = raw;
	const zone = text.indexOf("%");
	if (zone >= 0) text = text.slice(0, zone);
	if (!text.includes(":")) return null;
	let tail: number[] = [];
	const lastColon = text.lastIndexOf(":");
	if (text.slice(lastColon + 1).includes(".")) {
		const v4 = parseStrictV4(text.slice(lastColon + 1));
		if (!v4) return null;
		tail = v4;
		text = `${text.slice(0, lastColon + 1)}0:0`;
	}
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const groups = (s: string): number[] | null => {
		if (s === "") return [];
		const out: number[] = [];
		for (const g of s.split(":")) {
			if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
			out.push(Number.parseInt(g, 16));
		}
		return out;
	};
	const head = groups(halves[0] ?? "");
	const rest = halves.length === 2 ? groups(halves[1] ?? "") : [];
	if (!head || !rest) return null;
	let words: number[];
	if (halves.length === 2) {
		const missing = 8 - head.length - rest.length;
		if (missing < 1) return null;
		words = [...head, ...new Array<number>(missing).fill(0), ...rest];
	} else {
		words = head;
	}
	if (words.length !== 8) return null;
	if (tail.length === 4) {
		words[6] = (tail[0] as number) * 256 + (tail[1] as number);
		words[7] = (tail[2] as number) * 256 + (tail[3] as number);
	}
	return words.flatMap((w) => [w >> 8, w & 255]);
}

/** Parses an IPv4 or IPv6 literal (also the legacy IPv4 spellings); `null` when it is not one. */
export function parseAddress(text: string): ParsedAddress | null {
	let t = text.trim();
	if (t.startsWith("[") && t.endsWith("]")) t = t.slice(1, -1);
	if (t === "") return null;
	if (t.includes(":")) {
		const bytes = parseV6(t);
		return bytes ? { family: 6, bytes } : null;
	}
	const bytes = parseV4(t);
	return bytes ? { family: 4, bytes } : null;
}

function classifyV4(b: number[]): AddressClass {
	const [a, c, d] = [b[0] as number, b[1] as number, b[2] as number];
	if (a === 0) return "blocked"; // 0.0.0.0/8, "this network"
	if (a >= 224) return "blocked"; // multicast, reserved and broadcast
	if (a === 169 && c === 254) return "blocked"; // link-local, cloud metadata
	if (a === 100 && c === 100 && d === 100 && b[3] === 200) return "blocked"; // Alibaba metadata
	if (a === 168 && c === 63 && d === 129 && b[3] === 16) return "blocked"; // Azure platform (WireServer)
	if (a === 192 && c === 0 && d === 0) return "blocked"; // IETF protocol assignments
	if (a === 198 && (c === 18 || c === 19)) return "blocked"; // benchmarking, 198.18.0.0/15
	// Documentation: TEST-NET-1, TEST-NET-2, TEST-NET-3
	if (a === 192 && c === 0 && d === 2) return "blocked";
	if (a === 198 && c === 51 && d === 100) return "blocked";
	if (a === 203 && c === 0 && d === 113) return "blocked";
	if (a === 127) return "private";
	if (a === 10) return "private";
	if (a === 172 && c >= 16 && c <= 31) return "private";
	if (a === 192 && c === 168) return "private";
	if (a === 100 && c >= 64 && c <= 127) return "private"; // CGNAT
	return "public";
}

const same = (b: number[], prefix: number[]): boolean =>
	prefix.every((v, i) => b[i] === v);

/**
 * Where an RFC 6052 prefix of each length (32 to 96 bits) carries the IPv4
 * address: byte 8 (bits 64-71) is skipped and must be zero, and the bytes
 * after the IPv4 are the zero suffix.
 */
const RFC6052_LAYOUTS: { v4: number[]; zero: number[] }[] = [
	{ v4: [4, 5, 6, 7], zero: [8, 9, 10, 11, 12, 13, 14, 15] }, // /32
	{ v4: [5, 6, 7, 9], zero: [8, 10, 11, 12, 13, 14, 15] }, // /40
	{ v4: [6, 7, 9, 10], zero: [8, 11, 12, 13, 14, 15] }, // /48
	{ v4: [7, 9, 10, 11], zero: [8, 12, 13, 14, 15] }, // /56
	{ v4: [9, 10, 11, 12], zero: [8, 13, 14, 15] }, // /64
	{ v4: [12, 13, 14, 15], zero: [8] }, // /96
];

const RANK: Record<AddressClass, number> = {
	public: 0,
	private: 1,
	blocked: 2,
};

/**
 * The strictest class of an IPv4 address that `b` could carry for a NAT64
 * gateway with a prefix of its operator's own (RFC 6052), or `public` when
 * none of the layouts carries an internal one. Embedded addresses in 0.0.0.0/8
 * and 224.0.0.0/3 are ignored: they are what short host parts (`::1`,
 * `::1111`) read as, and a gateway does not reach a host through them.
 *
 * What this covers: addresses in the exact RFC 6052 form, with byte 8 (bits
 * 64-71) and the suffix zero, which is what a DNS64 server synthesises for any
 * prefix length, and so every address under a /96 prefix whose byte 8 is zero.
 * The well-known prefix 64:ff9b::/96 is handled in `classifyV6`, and the
 * local-use range 64:ff9b:1::/48 is blocked there entirely.
 *
 * What it does not cover: under an operator's own /32 to /64 prefix, an
 * address whose byte 8 or suffix is not zero. Translators do not always check
 * those bytes, so such an address may still be mapped to an internal IPv4.
 * It is not judged by that IPv4 because the same shape is common among
 * ordinary public hosts and would refuse them. An IPv6-only deployment behind
 * a NAT64 gateway with its own prefix should block internal ranges at the
 * network level; the webhooks guide says so.
 */
function embeddedV4Class(b: number[]): AddressClass {
	let worst: AddressClass = "public";
	for (const { v4, zero } of RFC6052_LAYOUTS) {
		if (!zero.every((i) => b[i] === 0)) continue;
		const inner = v4.map((i) => b[i] as number);
		const first = inner[0] as number;
		if (first === 0 || first >= 224) continue;
		const c = classifyV4(inner);
		if (RANK[c] > RANK[worst]) worst = c;
	}
	return worst;
}

function classifyV6(b: number[]): AddressClass {
	const zeros = (from: number, to: number) =>
		b.slice(from, to).every((x) => x === 0);
	if (zeros(0, 16)) return "blocked"; // ::
	if (zeros(0, 15) && b[15] === 1) return "private"; // ::1
	// IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::/96)
	if (zeros(0, 10) && b[10] === 0xff && b[11] === 0xff)
		return classifyV4(b.slice(12));
	if (zeros(0, 12)) return classifyV4(b.slice(12));
	// SIIT IPv4-translated (::ffff:0:a.b.c.d, ::ffff:0:0:0/96): never a real host
	if (zeros(0, 8) && b[8] === 0xff && b[9] === 0xff && zeros(10, 12))
		return "blocked";
	if (same(b, [0x00, 0x64, 0xff, 0x9b]) && zeros(4, 12))
		return classifyV4(b.slice(12));
	// Local-use NAT64 (64:ff9b:1::/48): where it puts the IPv4 is up to each network
	if (same(b, [0x00, 0x64, 0xff, 0x9b, 0x00, 0x01])) return "blocked";
	if (b[0] === 0x20 && b[1] === 0x02) return classifyV4(b.slice(2, 6)); // 6to4
	// Teredo (2001::/32) tunnels to an obfuscated IPv4
	if (same(b, [0x20, 0x01, 0x00, 0x00])) return "blocked";
	if (same(b, [0x20, 0x01, 0x0d, 0xb8])) return "blocked"; // documentation, 2001:db8::/32
	if (b[0] === 0xff) return "blocked"; // multicast
	if (b[0] === 0xfe && ((b[1] as number) & 0xc0) === 0x80) return "blocked"; // fe80::/10
	if (b[0] === 0xfe && ((b[1] as number) & 0xc0) === 0xc0) return "blocked"; // site-local, fec0::/10
	// AWS IPv6 metadata endpoint, inside the unique-local range
	if (
		same(b, [0xfd, 0x00, 0x0e, 0xc2]) &&
		zeros(4, 14) &&
		b[14] === 0x02 &&
		b[15] === 0x54
	)
		return "blocked";
	const own: AddressClass =
		((b[0] as number) & 0xfe) === 0xfc ? "private" : "public"; // fc00::/7
	// A NAT64 gateway with its operator's own prefix may turn this address
	// into an internal IPv4: the stricter of the two wins.
	const embedded = embeddedV4Class(b);
	return RANK[embedded] > RANK[own] ? embedded : own;
}

/** Where may a connection to this address go? Text that is not an address is `blocked`. */
export function classifyAddress(text: string): AddressClass {
	const parsed = parseAddress(text);
	if (!parsed) return "blocked";
	return parsed.family === 4
		? classifyV4(parsed.bytes)
		: classifyV6(parsed.bytes);
}
