import {
	createHash,
	createPublicKey,
	type KeyObject,
	verify,
} from "node:crypto";
import type { LicenseProblem } from "@ocicat/shared";

export type Problem = LicenseProblem;

/**
 * A public key Ocicat trusts: its 32 raw Ed25519 bytes in base64url without
 * padding (a JWK's `x`) and its `kid` (`kidOf`).
 */
export type TrustedKey = { readonly kid: string; readonly publicKey: string };

/** One list per family, so a license key never signs a module nor the other way round. */
export type TrustedKeys = {
	readonly license: readonly TrustedKey[];
	readonly module: readonly TrustedKey[];
};

/**
 * The keys this build trusts: Cactus Deck's production keys, one per family.
 * There is no way to add one at run time: tests pass their own lists.
 */
export const TRUSTED_KEYS: TrustedKeys = Object.freeze({
	license: Object.freeze([
		Object.freeze({
			kid: "cntSSuPYlwCBZx9d",
			publicKey: "vV-Y4rfaYBqZ_B_f8pSl0KHffUctfZaEsHekuWbRNvQ",
		}),
	]),
	module: Object.freeze([
		Object.freeze({
			kid: "tCPFrmr2CfTwfGcZ",
			publicKey: "wl5pueA0c2EQ1NgSSVAKBVHATurT-g2CeVVQu7ZnMFY",
		}),
	]),
});

/** What each family's signature covers before the signed bytes. */
export const SIGNED_PREFIX = {
	license: "ocicat-license\n",
	module: "ocicat-module\n",
} as const;
export type KeyFamily = keyof typeof SIGNED_PREFIX;

export const SIGNATURE_BYTES = 64;

/** Problem-or-result shape every verifier returns when it says no. */
export const refused = (problem: Problem) => ({ ok: false, problem }) as const;

/**
 * Base64 or base64url decoded strictly: the text must be exactly what
 * encoding its bytes gives back (Node's decoder skips what it does not
 * understand). base64 is padded; base64url is not.
 */
export function decodeStrict(
	text: string,
	encoding: "base64" | "base64url",
): Uint8Array | null {
	const bytes = Buffer.from(text, encoding);
	if (bytes.toString(encoding) !== text) return null;
	return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}

/** A public key's id: the first 16 characters of base64url(sha256(its 32 raw bytes)). */
export function kidOf(publicKey: string): string {
	const raw = decodeStrict(publicKey, "base64url");
	if (raw?.length !== 32)
		throw new Error("Invalid trusted key: it is not 32 bytes in base64url.");
	return createHash("sha256").update(raw).digest("base64url").slice(0, 16);
}

const imported = new WeakMap<TrustedKey, KeyObject>();

// A trusted entry is part of the build (or of a test): a wrong one is a bug,
// so it throws instead of quietly trusting nothing.
function keyObject(entry: TrustedKey): KeyObject {
	const known = imported.get(entry);
	if (known) return known;
	if (kidOf(entry.publicKey) !== entry.kid)
		throw new Error(
			`Invalid trusted key: the kid ${entry.kid} is not that of its public key.`,
		);
	const key = createPublicKey({
		key: { kty: "OKP", crv: "Ed25519", x: entry.publicKey },
		format: "jwk",
	});
	imported.set(entry, key);
	return key;
}

/**
 * The trusted key of `family` whose signature over the family's prefix plus
 * `signed` is `signature`, or null.
 */
export function signerOf(
	keys: readonly TrustedKey[],
	family: KeyFamily,
	signed: Uint8Array,
	signature: Uint8Array,
): TrustedKey | null {
	const message = Buffer.concat([
		Buffer.from(SIGNED_PREFIX[family], "utf8"),
		signed,
	]);
	return (
		keys.find((entry) => verify(null, message, keyObject(entry), signature)) ??
		null
	);
}

/** UTF-8 (strict, a byte-order mark kept so it fails) and then JSON; undefined if either fails. */
export function parseJsonBytes(bytes: Uint8Array): unknown {
	try {
		const text = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(bytes);
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/**
 * Why no trusted key verified these signed bytes. They are read only to tell
 * a key this build does not know (`unknown_key`) from a signature that does
 * not match (`bad_signature`); nothing else in them is used.
 */
export function unverified(
	keys: readonly TrustedKey[],
	signed: Uint8Array,
): "unknown_key" | "bad_signature" {
	const claimed = parseJsonBytes(signed);
	const kid =
		typeof claimed === "object" && claimed !== null && "kid" in claimed
			? claimed.kid
			: undefined;
	return typeof kid === "string" && !keys.some((k) => k.kid === kid)
		? "unknown_key"
		: "bad_signature";
}
