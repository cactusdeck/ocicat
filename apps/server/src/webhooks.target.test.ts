import { describe, expect, it } from "vitest";
import { checkTarget, selfGuard, TargetRefused } from "./webhooks";

const never = () => false;
const answers =
	(...addresses: string[]) =>
	async () =>
		addresses;

async function refused(
	url: string,
	opts: Parameters<typeof checkTarget>[1],
): Promise<string> {
	try {
		await checkTarget(url, opts);
	} catch (e) {
		if (e instanceof TargetRefused) return e.text.es;
		throw e;
	}
	throw new Error(`${url} was accepted`);
}

describe("checkTarget: addresses", () => {
	it("a public name resolves and the first checked address is the one to connect to", async () => {
		const t = await checkTarget("https://hook.example.com/a?x=1", {
			allowPrivate: false,
			lookup: answers("93.184.216.34", "8.8.8.8"),
			isSelf: never,
		});
		expect(t).toMatchObject({ address: "93.184.216.34", family: 4, port: 443 });
		expect(t.url.hostname).toBe("hook.example.com");
	});

	it("every answer must pass: one private or blocked address among public ones refuses the name", async () => {
		const opts = { allowPrivate: false, isSelf: never };
		await refused("https://mixed.example.com/", {
			...opts,
			lookup: answers("8.8.8.8", "10.0.0.5"),
		});
		await refused("https://mixed.example.com/", {
			...opts,
			lookup: answers("8.8.8.8", "169.254.169.254"),
		});
		await refused("https://mixed.example.com/", {
			...opts,
			lookup: answers("2606:4700::1111", "fd12::1"),
		});
		await refused("https://empty.example.com/", {
			...opts,
			lookup: answers(),
		});
	});

	it("a name that resolves to a private address needs the local-network mark; metadata and link-local never pass", async () => {
		const priv = answers("192.168.1.20");
		await refused("https://nas.example.com/", {
			allowPrivate: false,
			lookup: priv,
			isSelf: never,
		});
		const ok = await checkTarget("https://nas.example.com/", {
			allowPrivate: true,
			lookup: priv,
			isSelf: never,
		});
		expect(ok.address).toBe("192.168.1.20");
		for (const bad of [
			"169.254.169.254",
			"fe80::1",
			"fd00:ec2::254",
			"0.0.0.0",
			"::",
			"224.0.0.1",
			"ff02::1",
			"255.255.255.255",
			"::ffff:169.254.169.254",
		])
			await refused("https://sneaky.example.com/", {
				allowPrivate: true,
				lookup: answers(bad),
				isSelf: never,
			});
	});

	it("a name the resolver cannot find is refused with a plain message", async () => {
		const message = await refused("https://nope.example.com/", {
			allowPrivate: false,
			lookup: async () => {
				throw new Error("ENOTFOUND");
			},
			isSelf: never,
		});
		expect(message).toMatch(/resolver|encontr/i);
	});
});

describe("checkTarget: literal hosts and spellings", () => {
	const lookup = async () => {
		throw new Error("literals are never resolved");
	};
	const strict = { allowPrivate: false, lookup, isSelf: never };
	const local = { allowPrivate: true, lookup, isSelf: never };

	it.each([
		"http://127.0.0.1:8080/h",
		"http://2130706433/h",
		"http://0x7f000001/h",
		"http://0177.0.0.1/h",
		"http://127.1/h",
		"http://[::1]/h",
		"http://[::ffff:127.0.0.1]/h",
		"http://[::ffff:7f00:1]/h",
		"http://10.1.2.3/h",
		"http://100.64.0.9/h",
		"http://[fd12:3456::1]/h",
	])("%s is refused without the mark and accepted with it", async (url) => {
		await refused(url, strict);
		await checkTarget(url, local);
	});

	it.each([
		"http://169.254.169.254/latest/meta-data",
		"https://169.254.169.254/",
		"http://2852039166/",
		"http://0xa9fea9fe/",
		"http://0251.0376.0251.0376/",
		"http://[::ffff:169.254.169.254]/",
		"http://[::ffff:a9fe:a9fe]/",
		"http://[fd00:ec2::254]/",
		"http://[fe80::1]/",
		"http://0.0.0.0/",
		"http://0/",
		"http://[::]/",
		"http://224.0.0.1/",
		"http://[ff02::1]/",
		"http://255.255.255.255/",
	])("%s is refused even with the local-network mark", async (url) => {
		await refused(url, local);
	});

	it("http needs the mark; other schemes and credentials never pass", async () => {
		const open = { ...strict, lookup: answers("8.8.8.8") };
		await refused("http://hook.example.com/", open);
		await checkTarget("https://hook.example.com/", open);
		await checkTarget("http://hook.example.com/", {
			...open,
			allowPrivate: true,
		});
		for (const url of [
			"ftp://hook.example.com/",
			"file:///etc/passwd",
			"https://user:pw@hook.example.com/",
			"not a url",
			"",
		])
			await refused(url, { ...open, allowPrivate: true });
	});

	it("the server's own address is refused, with or without the mark", async () => {
		const self = (_ip: string, port: number, host: string) =>
			port === 3000 || host === "ocicat.example.com";
		await refused("http://127.0.0.1:3000/api", { ...local, isSelf: self });
		await refused("https://ocicat.example.com/api", {
			allowPrivate: true,
			lookup: answers("93.184.216.34"),
			isSelf: self,
		});
		await checkTarget("http://127.0.0.1:3001/api", { ...local, isSelf: self });
	});
});

async function reason(
	url: string,
	opts: Parameters<typeof checkTarget>[1],
): Promise<string> {
	try {
		await checkTarget(url, opts);
	} catch (e) {
		if (e instanceof TargetRefused) return e.reason;
		throw e;
	}
	throw new Error(`${url} was accepted`);
}

describe("final wave: refusal reasons, DNS deadline and the server itself", () => {
	it("each refusal says why in a short code (the save route shows it)", async () => {
		const base = { allowPrivate: false, isSelf: never };
		expect(await reason("not a url", base)).toBe("invalid");
		expect(await reason("ftp://h.example.com/", base)).toBe("scheme");
		expect(await reason("https://u:p@h.example.com/", base)).toBe(
			"credentials",
		);
		expect(await reason("http://h.example.com/", base)).toBe("http");
		expect(await reason("https://10.0.0.5:8080/hook", base)).toBe("private");
		expect(await reason("https://169.254.169.254/", base)).toBe("blocked");
		expect(
			await reason("https://nope.example.com/", {
				...base,
				lookup: async () => {
					throw new Error("ENOTFOUND");
				},
			}),
		).toBe("dns");
		expect(
			await reason("https://ocicat.example.com/", {
				...base,
				lookup: answers("93.184.216.34"),
				isSelf: () => true,
			}),
		).toBe("self");
	});

	it("M1: a resolver that never answers is refused within the deadline", async () => {
		const started = Date.now();
		const why = await reason("https://slow.example.com/", {
			allowPrivate: false,
			isSelf: never,
			lookup: () => new Promise<string[]>(() => {}),
			timeoutMs: 60,
		});
		expect(why).toBe("dns");
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	it("M6: the public host matches whatever its case or trailing dot", async () => {
		const self = selfGuard(
			{ port: 3000, publicUrl: "https://ocicat.example.com" },
			{ lookup: answers("93.184.216.34") },
		);
		const target = { allowPrivate: false, lookup: answers("93.184.216.34") };
		for (const host of [
			"ocicat.example.com",
			"OCICAT.Example.COM",
			"ocicat.example.com.",
		])
			expect(
				await reason(`https://${host}/api`, { ...target, isSelf: self }),
				host,
			).toBe("self");
		// Another port of the same host is another service.
		await checkTarget("https://ocicat.example.com:8443/api", {
			...target,
			isSelf: self,
		});
	});

	it("M6: an IP address of the public host is the server; another name on the same address is not", async () => {
		const self = selfGuard(
			{ port: 3000, publicUrl: "https://ocicat.example.com" },
			{ lookup: answers("93.184.216.34", "2606:2800:220:1::1") },
		);
		const target = { allowPrivate: false, isSelf: self };
		expect(await reason("https://93.184.216.34/api", target)).toBe("self");
		expect(await reason("https://[2606:2800:220:1::1]/api", target)).toBe(
			"self",
		);
		// A different site behind the same proxy is routed by its name: allowed.
		await checkTarget("https://n8n.example.com/hook", {
			...target,
			lookup: answers("93.184.216.34"),
		});
		await checkTarget("https://93.184.216.34:8443/api", target);
	});
});

describe("behind a proxy: the public host is the server before it is a private address", () => {
	it("the public URL's host and port are 'self' even when they resolve to loopback, without the mark", async () => {
		const self = selfGuard(
			{ port: 3000, publicUrl: "https://localhost:18443" },
			{ lookup: answers("127.0.0.1") },
		);
		const target = {
			allowPrivate: false,
			lookup: answers("127.0.0.1"),
			isSelf: self,
		};
		expect(await reason("https://localhost:18443/", target)).toBe("self");
		// Another port on loopback is just a private address.
		expect(await reason("https://localhost:2019/", target)).toBe("private");
	});

	it("N1: a refusal says whether it reveals the server's network (internal)", async () => {
		const internal = async (
			url: string,
			opts: Parameters<typeof checkTarget>[1],
		) => {
			try {
				await checkTarget(url, opts);
			} catch (e) {
				if (e instanceof TargetRefused) return [e.reason, e.internal];
				throw e;
			}
			throw new Error(`${url} was accepted`);
		};
		const base = { allowPrivate: false, isSelf: never };
		expect(await internal("http://h.example.com/", base)).toEqual([
			"http",
			false,
		]);
		expect(await internal("https://10.0.0.5/", base)).toEqual([
			"private",
			true,
		]);
		expect(await internal("https://169.254.169.254/", base)).toEqual([
			"blocked",
			true,
		]);
		expect(
			await internal("https://nope.example.com/", {
				...base,
				lookup: async () => {
					throw new Error("ENOTFOUND");
				},
			}),
		).toEqual(["dns", true]);
		// The public host is public knowledge; the server's own private address is not.
		const self = selfGuard(
			{ port: 3000, publicUrl: "https://ocicat.example.com" },
			{ lookup: answers("93.184.216.34") },
		);
		expect(
			await internal("https://ocicat.example.com/", {
				...base,
				lookup: answers("93.184.216.34"),
				isSelf: self,
			}),
		).toEqual(["self", false]);
		expect(
			await internal("http://127.0.0.1:3000/", {
				allowPrivate: false,
				isSelf: self,
			}),
		).toEqual(["http", false]);
		expect(
			await internal("https://127.0.0.1:3000/", { ...base, isSelf: self }),
		).toEqual(["self", true]);
	});
});
