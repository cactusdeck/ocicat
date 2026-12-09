import { describe, expect, it } from "vitest";
import { EXTENSION_ID } from "../extensionId";
import { isPlainPath } from "../plainPath";
import {
	LICENSE_PROBLEMS,
	License,
	MODULE_MAX_PATHS,
	ModuleManifest,
} from "./license";

const SHA = "a".repeat(64);
const KID = "AbCdEfGh-_123456";

const license = {
	v: 1,
	kid: KID,
	id: "lic-1",
	edition: "pro",
	buyer: "Ana Perez",
	issuedAt: "2026-01-15",
	updatesUntil: "2027-01-15",
};

const manifest = {
	kid: KID,
	id: "sample",
	version: "1.3.0",
	ocicat: "1.3",
	apiVersion: 1,
	publishedAt: "2026-11-01",
	server: "server.mjs",
	web: "web/index.js",
	files: { "server.mjs": SHA, "web/index.js": SHA, "web/app.css": SHA },
};

describe("extension ids", () => {
	it.each(["demo-x", "a-b", "x-"])("%j is no longer an id: no hyphen", (id) => {
		expect(EXTENSION_ID.test(id)).toBe(false);
	});

	it.each(["ab", "demo", "demox2", `a${"b".repeat(30)}`])(
		"%j is an id",
		(id) => {
			expect(EXTENSION_ID.test(id)).toBe(true);
		},
	);
});

describe("isPlainPath", () => {
	it.each(["a", "web/index.js", "a/b/c.min.js", "x_y~z@1+2-3"])(
		"%j is plain",
		(path) => expect(isPlainPath(path)).toBe(true),
	);

	it.each([
		"",
		".",
		"..",
		"../x",
		"a/../b",
		"a/./b",
		"/a",
		"a/",
		"a//b",
		".hidden",
		"a\\b",
		"a%2e",
		"a?b",
		"c:x",
	])("%j is not plain", (path) => expect(isPlainPath(path)).toBe(false));
});

describe("License", () => {
	it("accepts the payload a license key carries", () => {
		expect(License.parse(license)).toEqual(license);
		expect(License.parse({ ...license, edition: "agency" }).edition).toBe(
			"agency",
		);
	});

	it.each([
		["another version", { v: 2 }],
		["a kid that is not 16 base64url characters", { kid: "short" }],
		["a kid with padding", { kid: "AbCdEfGh-_12345=" }],
		["an empty id", { id: "" }],
		["an id over 64", { id: "x".repeat(65) }],
		["an unknown edition", { edition: "community" }],
		["an empty buyer", { buyer: "" }],
		["a buyer over 200", { buyer: "x".repeat(201) }],
		["a date that does not exist", { updatesUntil: "2027-02-30" }],
		["a date with a time", { issuedAt: "2026-01-15T00:00:00Z" }],
		["an unknown field", { seats: 5 }],
	])("rejects %s", (_, change) => {
		expect(License.safeParse({ ...license, ...change }).success).toBe(false);
	});

	it.each(["v", "kid", "id", "edition", "buyer", "issuedAt", "updatesUntil"])(
		"requires %s",
		(field) => {
			const { [field as keyof typeof license]: _, ...rest } = license;
			expect(License.safeParse(rest).success).toBe(false);
		},
	);

	it("takes the limits themselves", () => {
		expect(
			License.safeParse({
				...license,
				id: "x".repeat(64),
				buyer: "x".repeat(200),
				updatesUntil: "2028-02-29",
			}).success,
		).toBe(true);
	});
});

describe("ModuleManifest", () => {
	it("accepts a manifest with and without a web entry", () => {
		expect(ModuleManifest.parse(manifest)).toEqual(manifest);
		const { web: _, ...serverOnly } = manifest;
		expect(ModuleManifest.parse(serverOnly)).toEqual(serverOnly);
	});

	it.each([
		["an id with a hyphen", { id: "demo-x" }],
		["an id with capitals", { id: "Sample" }],
		["a version that is not x.y.z", { version: "1.3" }],
		["a version with a leading zero", { version: "1.03.0" }],
		["a pre-release version", { version: "1.3.0-beta.1" }],
		["an ocicat with a patch", { ocicat: "1.3.0" }],
		["an ocicat that is not numbers", { ocicat: "1.x" }],
		["a fractional apiVersion", { apiVersion: 1.5 }],
		["a string apiVersion", { apiVersion: "1" }],
		["a publishedAt that does not exist", { publishedAt: "2026-13-01" }],
		["a server that is not listed", { server: "other.mjs" }],
		["a web entry that is not listed", { web: "web/other.js" }],
		["a server path with ..", { server: "../server.mjs" }],
		["a listed path with ..", { files: { ...manifest.files, "../x": SHA } }],
		["a listed absolute path", { files: { ...manifest.files, "/x": SHA } }],
		[
			"a listed hash in capitals",
			{ files: { ...manifest.files, x: "A".repeat(64) } },
		],
		[
			"a listed hash that is short",
			{ files: { ...manifest.files, x: "a".repeat(63) } },
		],
		[
			"a listed path over 200",
			{ files: { ...manifest.files, ["x".repeat(201)]: SHA } },
		],
		["an unknown field", { signedBy: "me" }],
	])("rejects %s", (_, change) => {
		expect(ModuleManifest.safeParse({ ...manifest, ...change }).success).toBe(
			false,
		);
	});

	it("rejects a listed __proto__ instead of dropping it", () => {
		const files = JSON.parse(
			`{"server.mjs":"${SHA}","web/index.js":"${SHA}","__proto__":"${SHA}"}`,
		);
		expect(ModuleManifest.safeParse({ ...manifest, files }).success).toBe(
			false,
		);
	});

	it("takes up to 1.000 paths of up to 200 characters", () => {
		const many = (n: number) => {
			const files: Record<string, string> = { "server.mjs": SHA };
			for (let i = 1; i < n; i++) files[`f/${i}.js`] = SHA;
			return files;
		};
		const { web: _, ...base } = manifest;
		expect(MODULE_MAX_PATHS).toBe(1000);
		expect(
			ModuleManifest.safeParse({ ...base, files: many(1000) }).success,
		).toBe(true);
		expect(
			ModuleManifest.safeParse({ ...base, files: many(1001) }).success,
		).toBe(false);
		const long = "x".repeat(200);
		expect(
			ModuleManifest.safeParse({
				...base,
				server: long,
				files: { [long]: SHA },
			}).success,
		).toBe(true);
	});
});

describe("LICENSE_PROBLEMS", () => {
	it("lists every reason, the missing trusted keys first", () => {
		expect(LICENSE_PROBLEMS).toEqual([
			"no_trusted_keys",
			"malformed",
			"too_large",
			"unknown_key",
			"bad_signature",
			"bad_files",
			"other_version",
			"other_api",
			"no_license",
			"after_updates",
			"load_failed",
		]);
	});
});
