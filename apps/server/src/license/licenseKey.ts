import { License } from "@cactusdeck/pulso-shared";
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

/** The longest text taken as a license key, spaces around it included. */
export const LICENSE_TEXT_MAX = 4096;

/** What every license key begins with, before its first dot. */
export const LICENSE_HEAD = "OCICAT1";

/**
 * Checks a license key offline: `OCICAT1.<payload>.<signature>`, both in
 * base64url without padding, where the signature is Ed25519 over
 * `ocicat-license\n` plus the payload's decoded bytes, by a trusted license
 * key. The payload is read only after a key verified it.
 */
export function verifyLicense(
	text: string,
	keys: TrustedKeys,
): { ok: true; license: License } | { ok: false; problem: Problem } {
	if (keys.license.length === 0) return refused("no_trusted_keys");
	if (text.length > LICENSE_TEXT_MAX) return refused("too_large");
	const parts = text.trim().split(".");
	if (parts.length !== 3 || parts[0] !== LICENSE_HEAD)
		return refused("malformed");
	const payload = decodeStrict(parts[1] as string, "base64url");
	const signature = decodeStrict(parts[2] as string, "base64url");
	if (!payload || !signature || signature.length !== SIGNATURE_BYTES)
		return refused("malformed");

	const signer = signerOf(keys.license, "license", payload, signature);
	if (!signer) return refused(unverified(keys.license, payload));
	const license = License.safeParse(parseJsonBytes(payload));
	if (!license.success) return refused("malformed");
	if (license.data.kid !== signer.kid) return refused("bad_signature");
	return { ok: true, license: license.data };
}
