import { z } from "zod";
import { EXTENSION_ID } from "../extensionId";
import { isPlainPath } from "../plainPath";
import { CalendarDate } from "./task";

/**
 * Why a license key or a module file is not accepted, or why a module is not
 * active. When this build trusts no key, `no_trusted_keys` comes before any
 * other.
 */
export const LICENSE_PROBLEMS = [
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
] as const;
export const LicenseProblem = z.enum(LICENSE_PROBLEMS);
export type LicenseProblem = z.infer<typeof LicenseProblem>;

/** A signing key's id: the first 16 characters of base64url(sha256(its 32 raw bytes)). */
export const SigningKeyId = z.string().regex(/^[A-Za-z0-9_-]{16}$/);

export const LICENSE_EDITIONS = ["pro", "agency"] as const;

/** What a license key says, all of it signed. */
export const License = z.strictObject({
	v: z.literal(1),
	kid: SigningKeyId,
	id: z.string().min(1).max(64),
	edition: z.enum(LICENSE_EDITIONS),
	buyer: z.string().min(1).max(200),
	issuedAt: CalendarDate,
	updatesUntil: CalendarDate,
});
export type License = z.infer<typeof License>;

export const MODULE_MAX_PATHS = 1000;
export const MODULE_PATH_MAX = 200;

const ModulePath = z
	.string()
	.max(MODULE_PATH_MAX)
	.refine(isPlainPath, { message: "Not a plain relative path" });

// zod drops an own `__proto__` key from a record without a word: refuse it
// before, so the listed files are exactly the ones in the JSON.
const ModuleFiles = z
	.unknown()
	.refine(
		(v) =>
			!(typeof v === "object" && v !== null && Object.hasOwn(v, "__proto__")),
		{ message: "A path cannot be __proto__" },
	)
	.pipe(z.record(ModulePath, z.string().regex(/^[0-9a-f]{64}$/)))
	.refine((files) => Object.keys(files).length <= MODULE_MAX_PATHS, {
		message: `At most ${MODULE_MAX_PATHS} files`,
	});

/**
 * What a module file says of itself, all of it signed: who signed it, which
 * module and version, for which Pulso (`<major>.<minor>`) and host contract,
 * when it was published, its entry points and the sha256 (hex) of every file.
 */
export const ModuleManifest = z
	.strictObject({
		kid: SigningKeyId,
		id: z.string().regex(EXTENSION_ID),
		version: z
			.string()
			.max(32)
			.regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
		pulso: z.string().regex(/^\d+\.\d+$/),
		apiVersion: z.int(),
		publishedAt: CalendarDate,
		server: ModulePath,
		web: ModulePath.optional(),
		files: ModuleFiles,
	})
	.refine((m) => Object.hasOwn(m.files, m.server), {
		message: "The server entry is not a listed file",
		path: ["server"],
	})
	.refine((m) => m.web === undefined || Object.hasOwn(m.files, m.web), {
		message: "The web entry is not a listed file",
		path: ["web"],
	});
export type ModuleManifest = z.infer<typeof ModuleManifest>;
