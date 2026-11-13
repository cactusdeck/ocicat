import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { clientIp } from "./clientIp";

async function ipOf(
	trustProxy: boolean,
	xff: string | undefined,
	socket: string | null = "198.51.100.7",
) {
	const app = new Hono();
	app.get("/", (c) => c.text(clientIp(c, trustProxy)));
	const headers: Record<string, string> = xff ? { "x-forwarded-for": xff } : {};
	const res = await app.request(
		"/",
		{ headers },
		socket ? { incoming: { socket: { remoteAddress: socket } } } : {},
	);
	return res.text();
}

describe("clientIp", () => {
	it("uses the socket address when no proxy is trusted", async () => {
		expect(await ipOf(false, "1.2.3.4")).toBe("198.51.100.7");
	});

	it("uses the right-most X-Forwarded-For entry when a proxy is trusted", async () => {
		expect(await ipOf(true, "9.9.9.9, 1.2.3.4")).toBe("1.2.3.4");
		expect(await ipOf(true, "1.2.3.4")).toBe("1.2.3.4");
	});

	it("falls back to the socket for an absent, empty or invalid entry", async () => {
		for (const xff of [
			undefined,
			"",
			"1.2.3.4, nope",
			"<script>",
			"1.2.3.4,",
			"999.1.1.1",
		]) {
			expect(await ipOf(true, xff)).toBe("198.51.100.7");
		}
	});

	it("keys IPv6 by its /64 prefix and unmaps IPv4-mapped addresses", async () => {
		const a = await ipOf(true, "2001:db8:1:2::1");
		const b = await ipOf(true, "2001:DB8:1:2:ffff:ffff:ffff:ffff");
		const c = await ipOf(true, "2001:db8:1:3::1");
		expect(a).toBe(b);
		expect(a).not.toBe(c);
		expect(await ipOf(true, "::ffff:1.2.3.4")).toBe("1.2.3.4");
		expect(await ipOf(false, undefined, "2001:db8:1:2::9")).toBe(a);
	});

	it("is 'unknown' without any socket information", async () => {
		expect(await ipOf(false, undefined, null)).toBe("unknown");
	});
});
