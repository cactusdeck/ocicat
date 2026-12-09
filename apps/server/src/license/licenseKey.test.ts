import { describe, expect, it } from "vitest";
import { TRUSTED_KEYS, type TrustedKeys } from "./keys";
import { LICENSE_TEXT_MAX, verifyLicense } from "./licenseKey";
import {
	makeTestKeys,
	makeTestSigner,
	signTestLicense,
	type TestSigner,
} from "./testing";

const keys = makeTestKeys();

// Never compare or show a whole key in a test: a failure would print it.
const parts = (text: string) => {
	const [head, payload, signature] = text.split(".") as [
		string,
		string,
		string,
	];
	return { head, payload, signature };
};
const join = (p: { head: string; payload: string; signature: string }) =>
	`${p.head}.${p.payload}.${p.signature}`;
const flipBit = (b64url: string, at: number, bit = 0): string => {
	const bytes = Buffer.from(b64url, "base64url");
	bytes[at] = (bytes[at] as number) ^ (1 << bit);
	return bytes.toString("base64url");
};
const no = (problem: string) => ({ ok: false, problem });

describe("verifyLicense", () => {
	it("accepts a key signed by a trusted license key and returns what it says", () => {
		const text = signTestLicense(keys.license, {
			id: "lic-42",
			edition: "agency",
			buyer: "Estudio Norte",
			issuedAt: "2026-01-15",
			updatesUntil: "2027-01-15",
		});
		expect(text.startsWith("OCICAT1.")).toBe(true);
		expect(verifyLicense(text, keys.trusted)).toEqual({
			ok: true,
			license: {
				v: 1,
				kid: keys.license.kid,
				id: "lic-42",
				edition: "agency",
				buyer: "Estudio Norte",
				issuedAt: "2026-01-15",
				updatesUntil: "2027-01-15",
			},
		});
	});

	it("accepts a key pasted with spaces or a line break around it", () => {
		const text = signTestLicense(keys.license);
		expect(verifyLicense(`  ${text}\n`, keys.trusted).ok).toBe(true);
	});

	it("accepts a key of any trusted license key, so keys can rotate", () => {
		const old = makeTestSigner();
		const both: TrustedKeys = {
			license: [
				...keys.trusted.license,
				{ kid: old.kid, publicKey: old.publicKey },
			],
			module: keys.trusted.module,
		};
		expect(verifyLicense(signTestLicense(old), both).ok).toBe(true);
		expect(verifyLicense(signTestLicense(keys.license), both).ok).toBe(true);
	});

	it("says no_trusted_keys first when this build trusts no license key", () => {
		const valid = signTestLicense(keys.license);
		const none = { license: [], module: keys.trusted.module };
		expect(verifyLicense(valid, none)).toEqual(no("no_trusted_keys"));
		expect(verifyLicense("junk", none)).toEqual(no("no_trusted_keys"));
		expect(verifyLicense("x".repeat(LICENSE_TEXT_MAX + 1), none)).toEqual(
			no("no_trusted_keys"),
		);
	});

	it("the build's own keys refuse a key signed by a test key", () => {
		const problem = TRUSTED_KEYS.license.length
			? "unknown_key"
			: "no_trusted_keys";
		expect(verifyLicense(signTestLicense(keys.license), TRUSTED_KEYS)).toEqual(
			no(problem),
		);
	});

	it("rejects a changed bit in the payload", () => {
		const p = parts(signTestLicense(keys.license, { buyer: "Estudio Norte" }));
		const at = Buffer.from(p.payload, "base64url").indexOf("Estudio");
		expect(at).toBeGreaterThan(0);
		expect(
			verifyLicense(
				join({ ...p, payload: flipBit(p.payload, at) }),
				keys.trusted,
			),
		).toEqual(no("bad_signature"));
	});

	it("rejects every single changed bit of the payload or the signature", () => {
		const p = parts(signTestLicense(keys.license));
		const accepted: string[] = [];
		for (const field of ["payload", "signature"] as const) {
			const size = Buffer.from(p[field], "base64url").length;
			for (let at = 0; at < size; at++)
				for (let bit = 0; bit < 8; bit++) {
					const text = join({ ...p, [field]: flipBit(p[field], at, bit) });
					if (verifyLicense(text, keys.trusted).ok)
						accepted.push(`${field}[${at}]^${bit}`);
				}
		}
		expect(accepted).toEqual([]);
	});

	it("rejects a changed bit in the signature as bad_signature", () => {
		const p = parts(signTestLicense(keys.license));
		expect(
			verifyLicense(
				join({ ...p, signature: flipBit(p.signature, 10) }),
				keys.trusted,
			),
		).toEqual(no("bad_signature"));
	});

	it("says unknown_key for a key signed by a key it does not trust", () => {
		const stranger = makeTestSigner();
		expect(verifyLicense(signTestLicense(stranger), keys.trusted)).toEqual(
			no("unknown_key"),
		);
	});

	it("says bad_signature when the payload names a trusted kid another key signed", () => {
		const stranger = makeTestSigner();
		const forged = signTestLicense(stranger, { kid: keys.license.kid });
		expect(verifyLicense(forged, keys.trusted)).toEqual(no("bad_signature"));
	});

	it("does not take a module key's signature, nor a module signature, as a license", () => {
		// Signed by the module family's key: not a license key.
		expect(verifyLicense(signTestLicense(keys.module), keys.trusted)).toEqual(
			no("unknown_key"),
		);
		// The same key in both lists: the prefix still tells the families apart.
		const shared: TrustedKeys = {
			license: keys.trusted.license,
			module: keys.trusted.license,
		};
		const asModule = signTestLicense(
			keys.license,
			{},
			{ prefix: "ocicat-module\n" },
		);
		expect(verifyLicense(asModule, shared)).toEqual(no("bad_signature"));
	});

	it("says bad_signature when a trusted key signed a payload naming another kid", () => {
		const other = makeTestSigner();
		const both: TrustedKeys = {
			license: [
				...keys.trusted.license,
				{ kid: other.kid, publicKey: other.publicKey },
			],
			module: [],
		};
		const text = signTestLicense(keys.license, { kid: other.kid });
		expect(verifyLicense(text, both)).toEqual(no("bad_signature"));
	});

	it.each([
		["nothing", ""],
		[
			"another prefix",
			(s: TestSigner) => signTestLicense(s).replace("OCICAT1.", "OCICAT2."),
		],
		[
			"a missing part",
			(s: TestSigner) => signTestLicense(s).split(".").slice(0, 2).join("."),
		],
		["an extra part", (s: TestSigner) => `${signTestLicense(s)}.x`],
		[
			"a padded payload",
			(s: TestSigner) => {
				const p = parts(signTestLicense(s, { buyer: "ab" }));
				return join({ ...p, payload: `${p.payload}=` });
			},
		],
		[
			"a standard base64 character",
			(s: TestSigner) => {
				const p = parts(signTestLicense(s));
				return join({ ...p, signature: `${p.signature.slice(0, -1)}+` });
			},
		],
		[
			"garbage after the signature",
			(s: TestSigner) => {
				const p = parts(signTestLicense(s));
				return join({ ...p, signature: `${p.signature}!!` });
			},
		],
		[
			"a short signature",
			(s: TestSigner) => {
				const p = parts(signTestLicense(s));
				return join({ ...p, signature: p.signature.slice(0, 40) });
			},
		],
	] as const)("says malformed for %s", (_, make) => {
		const text = typeof make === "string" ? make : make(keys.license);
		expect(verifyLicense(text, keys.trusted)).toEqual(no("malformed"));
	});

	it.each<
		[string, Record<string, unknown>, Parameters<typeof signTestLicense>[2]]
	>([
		["a payload that is not JSON", {}, { raw: "not json" }],
		[
			"a payload that is not UTF-8",
			{},
			{ raw: new Uint8Array([0x7b, 0xff, 0x7d]) },
		],
		["a payload with a byte-order mark", {}, { bom: true }],
		["a payload with another version", { v: 2 }, {}],
		["a payload with an unknown field", { seats: 3 }, {}],
		["a payload with an unknown edition", { edition: "community" }, {}],
		[
			"a payload with a date that does not exist",
			{ updatesUntil: "2027-02-29" },
			{},
		],
		["a payload with a missing field", { buyer: undefined }, {}],
	])("says malformed for a signed %s", (_, fields, options) => {
		const text = signTestLicense(keys.license, fields, options);
		expect(verifyLicense(text, keys.trusted)).toEqual(no("malformed"));
	});

	it("takes a text of up to 4 KB and says too_large past it", () => {
		const text = signTestLicense(keys.license);
		const padded = text.padEnd(LICENSE_TEXT_MAX, " ");
		expect(LICENSE_TEXT_MAX).toBe(4096);
		expect(verifyLicense(padded, keys.trusted).ok).toBe(true);
		expect(verifyLicense(`${padded} `, keys.trusted)).toEqual(no("too_large"));
		expect(
			verifyLicense(
				signTestLicense(keys.license, { buyer: "x".repeat(200) }),
				keys.trusted,
			).ok,
		).toBe(true);
	});
});
