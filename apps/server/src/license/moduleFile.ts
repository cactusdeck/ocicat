import { createHash } from "node:crypto";
import { type License, ModuleManifest, z } from "@ocicat/shared";
import { HOST_API_VERSION } from "../extensions/types";
import {
	decodeStrict,
	type Problem,
	parseJsonBytes,
	refused,
	SIGNATURE_BYTES,
	signerOf,
	type TrustedKeys,
	unverified,
} from "./keys";

/** The module's file name in the data directory, and in a backup of it. */
export const MODULE_FILE = "module.ocicatmod";

/** The largest module file taken: 10 MB, checked before reading its JSON. */
export const MODULE_MAX_BYTES = 10 * 1024 * 1024;

// The `.ocicatmod` around the signed manifest. `files` is read from the parsed
// JSON itself (a record schema would drop an own `__proto__`).
const Archive = z.strictObject({
	format: z.literal(1),
	manifest: z.string(),
	signature: z.string(),
	files: z.record(z.string(), z.string()),
});

const sameSet = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && new Set([...a, ...b]).size === a.length;

/**
 * Checks a module file offline, all of it in memory: a JSON
 * `{format: 1, manifest, signature, files: {<path>: <content>}}` (base64,
 * padded) of at most 10 MB. The signature is Ed25519 over `ocicat-module\n`
 * plus the manifest's decoded bytes, by a trusted module key, and is checked
 * before the manifest is read. Then the files must be exactly the listed ones,
 * each with its sha256.
 */
export function verifyModule(
	bytes: Uint8Array,
	keys: TrustedKeys,
):
	| {
			ok: true;
			manifest: ModuleManifest;
			files: ReadonlyMap<string, Uint8Array>;
			/** The sha256 (hex) of the signed manifest's bytes: they cover every file. */
			build: string;
	  }
	| { ok: false; problem: Problem } {
	if (keys.module.length === 0) return refused("no_trusted_keys");
	if (bytes.length > MODULE_MAX_BYTES) return refused("too_large");
	const json = parseJsonBytes(bytes);
	const archive = Archive.safeParse(json);
	if (!archive.success) return refused("malformed");
	const signed = decodeStrict(archive.data.manifest, "base64");
	const signature = decodeStrict(archive.data.signature, "base64");
	if (!signed || !signature || signature.length !== SIGNATURE_BYTES)
		return refused("malformed");

	const signer = signerOf(keys.module, "module", signed, signature);
	if (!signer) return refused(unverified(keys.module, signed));
	const manifest = ModuleManifest.safeParse(parseJsonBytes(signed));
	if (!manifest.success) return refused("malformed");
	if (manifest.data.kid !== signer.kid) return refused("bad_signature");

	const given = (json as { files: Record<string, string> }).files;
	const listed = manifest.data.files;
	if (!sameSet(Object.keys(given), Object.keys(listed)))
		return refused("bad_files");
	const files = new Map<string, Uint8Array>();
	for (const [path, sha256] of Object.entries(listed)) {
		const content = decodeStrict(given[path] as string, "base64");
		if (!content) return refused("malformed");
		if (createHash("sha256").update(content).digest("hex") !== sha256)
			return refused("bad_files");
		// Its own copy: a short decode may be a view on Node's shared pool.
		files.set(path, new Uint8Array(content));
	}
	const build = createHash("sha256").update(signed).digest("hex");
	return { ok: true, manifest: manifest.data, files, build };
}

/**
 * Why a verified module cannot run here, or null: it must be for this Ocicat's
 * `<major>.<minor>` and this host contract, and come with a license whose
 * updates had not ended when it was published (an expired license keeps
 * modules published before its end). Dates are `YYYY-MM-DD`, compared as text.
 */
export function eligibility(q: {
	manifest: ModuleManifest;
	license: License | null;
	ocicatVersion: string;
}): Problem | null {
	const running = /^(\d+)\.(\d+)\./.exec(q.ocicatVersion);
	if (!running || `${running[1]}.${running[2]}` !== q.manifest.ocicat)
		return "other_version";
	if (q.manifest.apiVersion !== HOST_API_VERSION) return "other_api";
	if (!q.license) return "no_license";
	if (q.manifest.publishedAt > q.license.updatesUntil) return "after_updates";
	return null;
}
