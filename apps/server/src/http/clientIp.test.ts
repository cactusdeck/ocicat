import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { clientIp } from "./clientIp";

async function ipOf(
	trustProxy: boolean | "auto",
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

	describe("auto (the default)", () => {
		it("trusts X-Forwarded-For from a loopback or private peer", async () => {
			for (const peer of [
				"127.0.0.1",
				"127.8.9.10",
				"10.1.2.3",
				"172.16.0.5",
				"172.31.255.255",
				"192.168.1.20",
				"::1",
				"fd12:3456::1",
				"fc00::7",
				"::ffff:127.0.0.1",
				"::ffff:10.0.0.9",
				"::ffff:192.168.0.2",
			]) {
				expect(await ipOf("auto", "9.9.9.9, 1.2.3.4", peer)).toBe("1.2.3.4");
			}
		});

		it("ignores X-Forwarded-For from a public peer", async () => {
			for (const peer of [
				"198.51.100.7",
				"172.15.0.1",
				"172.32.0.1",
				"11.0.0.1",
				"192.169.0.1",
				"2001:db8::1",
				"fe00::1",
				"::ffff:8.8.8.8",
			]) {
				expect(await ipOf("auto", "1.2.3.4", peer)).toBe(
					await ipOf(false, "1.2.3.4", peer),
				);
			}
			expect(await ipOf("auto", "1.2.3.4", "198.51.100.7")).toBe(
				"198.51.100.7",
			);
		});

		it("falls back to the peer when the header is absent or garbage", async () => {
			expect(await ipOf("auto", undefined, "10.0.0.1")).toBe("10.0.0.1");
			expect(await ipOf("auto", "nope", "10.0.0.1")).toBe("10.0.0.1");
		});

		it("never trusts when there is no socket information", async () => {
			expect(await ipOf("auto", "1.2.3.4", null)).toBe("unknown");
		});
	});

	it("true trusts even a public peer; false never trusts a private one", async () => {
		expect(await ipOf(true, "1.2.3.4", "198.51.100.7")).toBe("1.2.3.4");
		expect(await ipOf(false, "1.2.3.4", "10.0.0.1")).toBe("10.0.0.1");
	});
});
