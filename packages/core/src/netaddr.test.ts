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
	// routable but internal cloud platform endpoints
	["168.63.129.16", "blocked"], // Azure platform (WireServer)
	["168.63.129.15", "public"],
	["168.63.129.17", "public"],
	["::ffff:168.63.129.16", "blocked"],
	["64:ff9b::a83f:8110", "blocked"],
	["2a00:1234::a83f:8110", "blocked"],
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
	// final wave I7: benchmarking (198.18.0.0/15)
	["198.18.0.10", "blocked"],
	["198.19.255.255", "blocked"],
	["198.17.255.255", "public"],
	["198.20.0.1", "public"],
	// documentation ranges (TEST-NET-1/2/3)
	["192.0.2.1", "blocked"],
	["192.0.3.1", "public"],
	["198.51.100.7", "blocked"],
	["198.51.101.1", "public"],
	["203.0.113.9", "blocked"],
	["203.0.114.1", "public"],
	["::ffff:198.51.100.7", "blocked"],
	// Teredo (2001::/32) reaches an embedded IPv4
	["2001::1", "blocked"],
	["2001:0:4136:e378:8000:63bf:3fff:fdd2", "blocked"],
	["2001:1::1", "public"],
	// local-use NAT64 (64:ff9b:1::/48): its layout is the operator's choice, so never allowed
	["64:ff9b:1::a00:5", "blocked"],
	["64:ff9b:1::a9fe:a9fe", "blocked"],
	["64:ff9b:1::808:808", "blocked"],
	["64:ff9b:1:ffff::7f00:1", "blocked"],
	["64:ff9b:1:a00:0:500::", "blocked"],
	["64:ff9b:2::808:808", "public"],
	// An operator's own NAT64 prefix (RFC 6052, /32 to /96) carrying an internal IPv4
	["2a00:1234::a9fe:a9fe", "blocked"], // /96, 169.254.169.254
	["2a00:1234::c0a8:101", "private"], // /96, 192.168.1.1
	["2a00:1234:5678:9abc:7f:0:100:0", "private"], // /64, 127.0.0.1
	["2a00:1234:5678:9aac:10:1::", "private"], // /56, 172.16.0.1
	["2a00:1234:5678:a00:0:500::", "private"], // /48, 10.0.0.5
	["2a00:1234:56a9:fea9:fe::", "blocked"], // /40, 169.254.169.254
	["2a00:1234:a9fe:a9fe::", "blocked"], // /32, 169.254.169.254
	["2a00:1234:5678:6440:0:100::", "private"], // /48, 100.64.0.1 (CGNAT)
	["fd00:1::a9fe:a9fe", "blocked"], // a unique-local prefix reaching metadata
	["fd00:1::a00:1", "private"],
	// ... while ordinary public IPv6 hosts stay public
	["2a00:1234::808:808", "public"], // embeds a public IPv4
	["2a00:1234::1", "public"],
	["2a00:1234::1111", "public"],
	["2a00:1234:5678:9abc::1", "public"],
	["2a00:1234:5678:9abc::", "public"],
	["2a00:1234:5678:9abc:1:2:3:4", "public"],
	["2a00:1234:5678:9abc:21e:c2ff:fe00:1234", "public"], // EUI-64 host part
	["2a00:1234:5678:9abc:c0a8:101:0:0", "public"], // bits 64-71 not zero: not RFC 6052
	["2a03:2880:f12f:83:face:b00c:0:25de", "public"],
	["2a00:1450:4001:82a::200e", "public"],
	["2620:1ec:c11::200", "public"],
	// SIIT IPv4-translated (::ffff:0:0:0/96)
	["::ffff:0:a00:5", "blocked"],
	["::ffff:0:808:808", "blocked"],
	// IPv6 documentation (2001:db8::/32) and deprecated site-local (fec0::/10)
	["2001:db8::1", "blocked"],
	["2001:db8:ffff::1", "blocked"],
	["2001:db9::1", "public"],
	["fec0::1", "blocked"],
	["feff::1", "blocked"],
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
