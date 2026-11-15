import { describe, expect, it } from "vitest";
import { classifyAddress, parseAddress } from "./netaddr";

type Row = [string, "public" | "private" | "blocked"];

const TABLE: Row[] = [
	// IPv4 public
	["8.8.8.8", "public"],
	["93.184.216.34", "public"],
	["172.15.255.255", "public"],
	["172.32.0.1", "public"],
	["100.63.255.255", "public"],
	["100.128.0.1", "public"],
	["11.0.0.1", "public"],
	// IPv4 private / loopback / CGNAT
	["10.0.0.1", "private"],
	["10.255.255.255", "private"],
	["172.16.0.1", "private"],
	["172.31.255.255", "private"],
	["192.168.1.1", "private"],
	["127.0.0.1", "private"],
	["127.255.255.254", "private"],
	["100.64.0.1", "private"],
	["100.127.255.255", "private"],
	// IPv4 never allowed
	["0.0.0.0", "blocked"],
	["0.1.2.3", "blocked"],
	["169.254.169.254", "blocked"],
	["169.254.0.1", "blocked"],
	["100.100.100.200", "blocked"],
	["224.0.0.1", "blocked"],
	["239.255.255.255", "blocked"],
	["255.255.255.255", "blocked"],
	["240.0.0.1", "blocked"],
	["192.0.0.192", "blocked"],
	// legacy IPv4 spellings (decimal, octal, hex, short forms)
	["2130706433", "private"],
	["0x7f000001", "private"],
	["0177.0.0.1", "private"],
	["127.1", "private"],
	["2852039166", "blocked"],
	["0xa9fea9fe", "blocked"],
	["0251.0376.0251.0376", "blocked"],
	["169.254.43518", "blocked"],
	["0", "blocked"],
	["134744072", "public"],
	// IPv6
	["::1", "private"],
	["::", "blocked"],
	["fe80::1", "blocked"],
	["febf::1", "blocked"],
	["fc00::1", "private"],
	["fd12:3456::1", "private"],
	["fd00:ec2::254", "blocked"],
	["ff02::1", "blocked"],
	["ff00::", "blocked"],
	["2001:4860:4860::8888", "public"],
	["2606:4700::1111", "public"],
	// IPv4 inside IPv6
	["::ffff:8.8.8.8", "public"],
	["::ffff:127.0.0.1", "private"],
	["::ffff:169.254.169.254", "blocked"],
	["::ffff:a9fe:a9fe", "blocked"],
	["::ffff:7f00:1", "private"],
	["::ffff:10.1.2.3", "private"],
	["::127.0.0.1", "private"],
	["::8.8.8.8", "public"],
	["::169.254.169.254", "blocked"],
	["64:ff9b::a9fe:a9fe", "blocked"],
	["64:ff9b::7f00:1", "private"],
	["2002:a9fe:a9fe::1", "blocked"],
	["2002:7f00:1::", "private"],
	["0:0:0:0:0:ffff:127.0.0.1", "private"],
	["[::1]", "private"],
	["fe80::1%eth0", "blocked"],
];

describe("classifyAddress", () => {
	it.each(TABLE)("%s is %s", (text, expected) => {
		expect(classifyAddress(text)).toBe(expected);
	});

	it.each([
		"",
		"example.com",
		"1.2.3.4.5",
		"256.1.1.1",
		"1.2.3.256",
		"0x",
		"08.0.0.1",
		"1::2::3",
		"12345::1",
		"gggg::1",
		"::ffff:1.2.3",
		"4294967296",
		"-1",
		"1.2.3.",
	])("%j is not an address and is blocked", (text) => {
		expect(parseAddress(text)).toBeNull();
		expect(classifyAddress(text)).toBe("blocked");
	});
});
