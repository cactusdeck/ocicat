import { createHash } from "node:crypto";
import type { License, ModuleManifest } from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { HOST_API_VERSION } from "../extensions/types";
import { TRUSTED_KEYS, type TrustedKeys } from "./keys";
import { verifyLicense } from "./licenseKey";
import { eligibility, MODULE_MAX_BYTES, verifyModule } from "./moduleFile";
import {
	makeTestKeys,
	makeTestSigner,
	packTestModule,
	signTestLicense,
} from "./testing";

const keys = makeTestKeys();
const text = new TextEncoder();
const no = (problem: string) => ({ ok: false, problem });

const SERVER = "export default { id: 'sample' };\n";
const WEB = "export const chunk = 1;\n";
const files = {
	"server.mjs": SERVER,
	"web/index.js": WEB,
	"web/app.css": "a{}",
};
const sha = (s: string | Uint8Array) =>
	createHash("sha256").update(s).digest("hex");

type Archive = {
	format: number;
	manifest: string;
	signature: string;
	files: Record<string, string>;
};
/** Changes the .ocicatmod as a JSON object, without signing again. */
const edit = (bytes: Uint8Array, change: (a: Archive) => void): Uint8Array => {
	const archive = JSON.parse(Buffer.from(bytes).toString("utf8")) as Archive;
	change(archive);
	return text.encode(JSON.stringify(archive));
};
const flipBit = (b64: string, at: number, bit = 0): string => {
	const bytes = Buffer.from(b64, "base64");
	bytes[at] = (bytes[at] as number) ^ (1 << bit);
	return bytes.toString("base64");
};
const valid = () =>
	packTestModule(keys.module, { files, manifest: { web: "web/index.js" } });

describe("verifyModule", () => {
	it("accepts a module signed by a trusted module key, with its files", () => {
		const result = verifyModule(valid(), keys.trusted);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.manifest).toEqual({
			kid: keys.module.kid,
			id: "sample",
			version: "1.0.0",
			ocicat: "0.0",
			apiVersion: HOST_API_VERSION,
			publishedAt: "2026-11-01",
			server: "server.mjs",
			web: "web/index.js",
			files: {
				"server.mjs": sha(SERVER),
				"web/index.js": sha(WEB),
				"web/app.css": sha("a{}"),
			},
		});
		expect([...result.files.keys()].sort()).toEqual([
			"server.mjs",
			"web/app.css",
			"web/index.js",
		]);
		expect(Buffer.from(result.files.get("server.mjs") ?? []).toString()).toBe(
			SERVER,
		);
		expect(result.files.get("web/index.js")).toBeInstanceOf(Uint8Array);
		// Each file its own bytes, not a view on a shared pool (C8: the build).
		for (const bytes of result.files.values())
			expect(
				bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.length,
			).toBe(true);
		expect(result.build).toMatch(/^[0-9a-f]{64}$/);
	});

	it("the build is the manifest's sha256: same bytes, same build; another file, another build", () => {
		const one = packTestModule(keys.module, {
			files: { "server.mjs": SERVER },
		});
		const other = packTestModule(keys.module, {
			files: { "server.mjs": `${SERVER}\n` },
		});
		const a = verifyModule(one, keys.trusted);
		const b = verifyModule(one, keys.trusted);
		const c = verifyModule(other, keys.trusted);
		if (!a.ok || !b.ok || !c.ok) throw new Error("not verified");
		expect(a.build).toBe(b.build);
		expect(c.build).not.toBe(a.build);
	});

	it("accepts an empty file and binary files", () => {
		const bytes = new Uint8Array([0, 255, 128, 10]);
		const result = verifyModule(
			packTestModule(keys.module, {
				files: { "server.mjs": SERVER, "empty.txt": "", "img.png": bytes },
			}),
			keys.trusted,
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.files.get("empty.txt")).toEqual(new Uint8Array());
		expect(result.files.get("img.png")).toEqual(bytes);
	});

	it("the build's own keys refuse a module signed by a test key", () => {
		const problem = TRUSTED_KEYS.module.length
			? "unknown_key"
			: "no_trusted_keys";
		expect(verifyModule(valid(), TRUSTED_KEYS)).toEqual(no(problem));
	});

	it("says no_trusted_keys first when this build trusts no module key", () => {
		const none = { license: keys.trusted.license, module: [] };
		expect(verifyModule(valid(), none)).toEqual(no("no_trusted_keys"));
		expect(verifyModule(text.encode("junk"), none)).toEqual(
			no("no_trusted_keys"),
		);
		expect(verifyModule(new Uint8Array(MODULE_MAX_BYTES + 1), none)).toEqual(
			no("no_trusted_keys"),
		);
	});

	it("takes up to 10 MB and says too_large past it, before reading the JSON", () => {
		expect(MODULE_MAX_BYTES).toBe(10 * 1024 * 1024);
		const module = valid();
		const full = new Uint8Array(MODULE_MAX_BYTES).fill(0x20);
		full.set(module);
		expect(verifyModule(full, keys.trusted).ok).toBe(true);
		const over = new Uint8Array(MODULE_MAX_BYTES + 1).fill(0x20);
		over.set(module);
		expect(verifyModule(over, keys.trusted)).toEqual(no("too_large"));
		const huge = new Uint8Array(MODULE_MAX_BYTES + 1).fill(0x5b); // "[[[[…"
		expect(verifyModule(huge, keys.trusted)).toEqual(no("too_large"));
	});

	it("rejects a changed bit in the manifest", () => {
		const bytes = edit(valid(), (a) => {
			const at = Buffer.from(a.manifest, "base64").indexOf("1.0.0");
			a.manifest = flipBit(a.manifest, at + 4); // "1.0.1"
		});
		expect(verifyModule(bytes, keys.trusted)).toEqual(no("bad_signature"));
	});

	it("rejects every single changed bit of the manifest or the signature", () => {
		const module = valid();
		const archive = JSON.parse(Buffer.from(module).toString()) as Archive;
		const accepted: string[] = [];
		for (const field of ["manifest", "signature"] as const) {
			const size = Buffer.from(archive[field], "base64").length;
			for (let at = 0; at < size; at++)
				for (let bit = 0; bit < 8; bit++) {
					const bytes = edit(module, (a) => {
						a[field] = flipBit(a[field], at, bit);
					});
					if (verifyModule(bytes, keys.trusted).ok)
						accepted.push(`${field}[${at}]^${bit}`);
				}
		}
		expect(accepted).toEqual([]);
	});

	it("rejects a changed bit in the signature as bad_signature", () => {
		const bytes = edit(valid(), (a) => {
			a.signature = flipBit(a.signature, 7);
		});
		expect(verifyModule(bytes, keys.trusted)).toEqual(no("bad_signature"));
	});

	it("rejects a changed bit in a file as bad_files", () => {
		const bytes = edit(valid(), (a) => {
			a.files["server.mjs"] = flipBit(a.files["server.mjs"] as string, 3);
		});
		expect(verifyModule(bytes, keys.trusted)).toEqual(no("bad_files"));
	});

	it("says bad_files for an extra file, a missing one or one under ..", () => {
		const extra = edit(valid(), (a) => {
			a.files["web/more.js"] = Buffer.from("x").toString("base64");
		});
		const missing = edit(valid(), (a) => {
			delete a.files["web/app.css"];
		});
		const dotdot = edit(valid(), (a) => {
			a.files["../evil.mjs"] = Buffer.from("x").toString("base64");
		});
		const renamed = edit(valid(), (a) => {
			a.files["web/../server.mjs"] = a.files["server.mjs"] as string;
			delete a.files["server.mjs"];
		});
		const proto = text.encode(
			Buffer.from(valid())
				.toString()
				.replace('"files":{', '"files":{"__proto__":"eA==",'),
		);
		for (const bytes of [extra, missing, dotdot, renamed, proto])
			expect(verifyModule(bytes, keys.trusted)).toEqual(no("bad_files"));
	});

	it("says malformed for a signed manifest that lists a path with ..", () => {
		const bytes = packTestModule(keys.module, {
			files,
			manifest: {
				files: { "server.mjs": sha(SERVER), "../x.js": sha("x") },
			},
		});
		expect(verifyModule(bytes, keys.trusted)).toEqual(no("malformed"));
	});

	it.each([
		["a signed manifest that is not JSON", { raw: "nope" }],
		["a signed manifest with an unknown field", { manifest: { extra: 1 } }],
		[
			"a signed manifest whose server is not listed",
			{ manifest: { server: "x.mjs" } },
		],
		[
			"a signed manifest with a hyphen in the id",
			{ manifest: { id: "demo-x" } },
		],
		[
			"a signed manifest with a date that does not exist",
			{ manifest: { publishedAt: "2026-02-30" } },
		],
	] as const)("says malformed for %s", (_, input) => {
		expect(
			verifyModule(packTestModule(keys.module, input), keys.trusted),
		).toEqual(no("malformed"));
	});

	it("says malformed for a .ocicatmod that is not the expected JSON", () => {
		const cases: Uint8Array[] = [
			new Uint8Array(),
			text.encode("not json"),
			new Uint8Array([0x7b, 0xff, 0x7d]),
			text.encode("[]"),
			edit(valid(), (a) => {
				a.format = 2;
			}),
			edit(valid(), (a) => {
				(a as Record<string, unknown>).extra = true;
			}),
			edit(valid(), (a) => {
				(a as Record<string, unknown>).files = ["server.mjs"];
			}),
			edit(valid(), (a) => {
				(a.files as Record<string, unknown>)["server.mjs"] = 3;
			}),
		];
		for (const bytes of cases)
			expect(verifyModule(bytes, keys.trusted)).toEqual(no("malformed"));
	});

	it("says malformed for base64 that is not strict", () => {
		const garbage = (field: "manifest" | "signature") =>
			edit(valid(), (a) => {
				a[field] = `${a[field]}!!`;
			});
		// A manifest whose base64 needs padding, whatever the length of its
		// field names: one of three consecutive lengths always does.
		const needsPadding = ["1.0.0", "1.0.10", "1.0.100"]
			.map((version) =>
				packTestModule(keys.module, { files, manifest: { version } }),
			)
			.find((m) => /"manifest":"[^"]*="/.test(Buffer.from(m).toString()));
		if (!needsPadding) throw new Error("no manifest needs padding");
		const unpadded = edit(needsPadding, (a) => {
			a.manifest = a.manifest.replace(/=+$/, "");
		});
		const padded = packTestModule(keys.module, {
			files: { "server.mjs": SERVER, "pad.txt": "x" },
		});
		const urlSafe = edit(padded, (a) => {
			a.files["pad.txt"] = Buffer.from("x").toString("base64url");
		});
		const shortSignature = edit(valid(), (a) => {
			a.signature = Buffer.from(a.signature, "base64")
				.subarray(0, 63)
				.toString("base64");
		});
		for (const bytes of [
			garbage("manifest"),
			garbage("signature"),
			shortSignature,
		])
			expect(verifyModule(bytes, keys.trusted)).toEqual(no("malformed"));
		expect(verifyModule(needsPadding, keys.trusted).ok).toBe(true);
		expect(verifyModule(unpadded, keys.trusted)).toEqual(no("malformed"));
		expect(verifyModule(padded, keys.trusted).ok).toBe(true);
		expect(verifyModule(urlSafe, keys.trusted)).toEqual(no("malformed"));
	});

	it("says unknown_key for a module signed by a key it does not trust", () => {
		const stranger = makeTestSigner();
		expect(
			verifyModule(packTestModule(stranger, { files }), keys.trusted),
		).toEqual(no("unknown_key"));
	});

	it("says bad_signature when the manifest names a trusted kid another key signed", () => {
		const stranger = makeTestSigner();
		const forged = packTestModule(stranger, {
			files,
			manifest: { kid: keys.module.kid },
		});
		expect(verifyModule(forged, keys.trusted)).toEqual(no("bad_signature"));
	});

	it("says bad_signature when a trusted key signed a manifest naming another kid", () => {
		const other = makeTestSigner();
		const both: TrustedKeys = {
			license: [],
			module: [
				...keys.trusted.module,
				{ kid: other.kid, publicKey: other.publicKey },
			],
		};
		const bytes = packTestModule(keys.module, {
			files,
			manifest: { kid: other.kid },
		});
		expect(verifyModule(bytes, both)).toEqual(no("bad_signature"));
	});

	it("does not take a license key's signature, nor a license signature, as a module", () => {
		// Signed by the license family's key: not a module key.
		expect(
			verifyModule(packTestModule(keys.license, { files }), keys.trusted),
		).toEqual(no("unknown_key"));
		// The same key in both lists: the prefix still tells the families apart.
		const shared: TrustedKeys = {
			license: keys.trusted.module,
			module: keys.trusted.module,
		};
		const asLicense = packTestModule(keys.module, {
			files,
			prefix: "ocicat-license\n",
		});
		expect(verifyModule(asLicense, shared)).toEqual(no("bad_signature"));
		// A license key's own bytes are not a module either.
		const license = signTestLicense(keys.module);
		expect(verifyModule(text.encode(license), shared)).toEqual(no("malformed"));
		expect(verifyLicense(license, shared).ok).toBe(true);
	});

	it("accepts a module of any trusted module key, so keys can rotate", () => {
		const old = makeTestSigner();
		const both: TrustedKeys = {
			license: [],
			module: [
				{ kid: old.kid, publicKey: old.publicKey },
				...keys.trusted.module,
			],
		};
		expect(verifyModule(packTestModule(old, { files }), both).ok).toBe(true);
		expect(verifyModule(valid(), both).ok).toBe(true);
	});

	it("refuses a trusted entry whose kid is not its public key's", () => {
		const other = makeTestSigner();
		const wrong: TrustedKeys = {
			license: [],
			module: [{ kid: other.kid, publicKey: keys.module.publicKey }],
		};
		expect(() => verifyModule(valid(), wrong)).toThrow(/trusted key/i);
	});
});

const manifest = (change: Partial<ModuleManifest> = {}): ModuleManifest => ({
	kid: keys.module.kid,
	id: "sample",
	version: "1.3.2",
	ocicat: "1.3",
	apiVersion: HOST_API_VERSION,
	publishedAt: "2027-01-15",
	server: "server.mjs",
	files: { "server.mjs": sha(SERVER) },
	...change,
});
const license = (change: Partial<License> = {}): License => ({
	v: 1,
	kid: keys.license.kid,
	id: "lic-1",
	edition: "pro",
	buyer: "Estudio Norte",
	issuedAt: "2026-01-15",
	updatesUntil: "2027-01-15",
	...change,
});

describe("eligibility", () => {
	it.each(["1.3.0", "1.3.9", "1.3.12"])(
		"a module for 1.3 runs on Ocicat %s",
		(ocicatVersion) => {
			expect(
				eligibility({
					manifest: manifest(),
					license: license(),
					ocicatVersion,
				}),
			).toBeNull();
		},
	);

	it.each(["1.4.0", "1.2.9", "2.3.0", "11.3.0", "1.30.0", "0.0.0", "junk", ""])(
		"a module for 1.3 is other_version on Ocicat %j",
		(ocicatVersion) => {
			expect(
				eligibility({
					manifest: manifest(),
					license: license(),
					ocicatVersion,
				}),
			).toBe("other_version");
		},
	);

	it("is other_api for another version of the host contract", () => {
		expect(
			eligibility({
				manifest: manifest({ apiVersion: HOST_API_VERSION + 1 }),
				license: license(),
				ocicatVersion: "1.3.0",
			}),
		).toBe("other_api");
	});

	it("is no_license without a license", () => {
		expect(
			eligibility({
				manifest: manifest(),
				license: null,
				ocicatVersion: "1.3.0",
			}),
		).toBe("no_license");
	});

	it("takes a module published on the last day of updates, not the day after", () => {
		const until = license({ updatesUntil: "2027-01-15" });
		const on = manifest({ publishedAt: "2027-01-15" });
		const after = manifest({ publishedAt: "2027-01-16" });
		expect(
			eligibility({ manifest: on, license: until, ocicatVersion: "1.3.0" }),
		).toBeNull();
		expect(
			eligibility({ manifest: after, license: until, ocicatVersion: "1.3.0" }),
		).toBe("after_updates");
		const yearEnd = license({ updatesUntil: "2026-12-31" });
		expect(
			eligibility({
				manifest: manifest({ publishedAt: "2027-01-01" }),
				license: yearEnd,
				ocicatVersion: "1.3.0",
			}),
		).toBe("after_updates");
	});

	it("keeps a module published before an expired license's end of updates", () => {
		const expired = license({
			issuedAt: "2020-01-01",
			updatesUntil: "2021-01-01",
		});
		expect(
			eligibility({
				manifest: manifest({ publishedAt: "2020-06-30" }),
				license: expired,
				ocicatVersion: "1.3.0",
			}),
		).toBeNull();
	});

	it("checks version, then contract, then license, then dates", () => {
		const worst = {
			manifest: manifest({ apiVersion: 99, publishedAt: "2030-01-01" }),
			license: null,
			ocicatVersion: "1.4.0",
		};
		expect(eligibility(worst)).toBe("other_version");
		expect(eligibility({ ...worst, ocicatVersion: "1.3.0" })).toBe("other_api");
		expect(
			eligibility({
				...worst,
				ocicatVersion: "1.3.0",
				manifest: manifest({ publishedAt: "2030-01-01" }),
			}),
		).toBe("no_license");
	});

	it("goes end to end: a verified module and a verified license", () => {
		const lic = verifyLicense(
			signTestLicense(keys.license, { updatesUntil: "2026-12-31" }),
			keys.trusted,
		);
		const mod = verifyModule(
			packTestModule(keys.module, {
				files,
				manifest: { ocicat: "1.3", publishedAt: "2026-12-31" },
			}),
			keys.trusted,
		);
		expect(lic.ok && mod.ok).toBe(true);
		if (!lic.ok || !mod.ok) return;
		expect(
			eligibility({
				manifest: mod.manifest,
				license: lic.license,
				ocicatVersion: "1.3.4",
			}),
		).toBeNull();
	});
});
