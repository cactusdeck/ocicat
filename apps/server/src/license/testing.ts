// Ephemeral keys and signed files for tests. Production code never imports
// this file: the pairs live in memory only and the private key is a
// KeyObject that is never exported.
import {
	createHash,
	generateKeyPairSync,
	type KeyObject,
	sign,
} from "node:crypto";
import { HOST_API_VERSION } from "../extensions/types";
import { kidOf, SIGNED_PREFIX, type TrustedKeys } from "./keys";
import { LICENSE_HEAD } from "./licenseKey";

export type TestSigner = {
	readonly kid: string;
	readonly publicKey: string;
	readonly privateKey: KeyObject;
};

export type TestKeys = {
	readonly license: TestSigner;
	readonly module: TestSigner;
	/** The two public keys, each in its family's list. */
	readonly trusted: TrustedKeys;
};

/** A fresh Ed25519 pair, in memory. */
export function makeTestSigner(): TestSigner {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const x = publicKey.export({ format: "jwk" }).x as string;
	return { kid: kidOf(x), publicKey: x, privateKey };
}

/** One fresh pair per family, and the lists that trust them. */
export function makeTestKeys(): TestKeys {
	const license = makeTestSigner();
	const module = makeTestSigner();
	const entry = (s: TestSigner) => ({ kid: s.kid, publicKey: s.publicKey });
	return {
		license,
		module,
		trusted: { license: [entry(license)], module: [entry(module)] },
	};
}

const signed = (
	signer: TestSigner,
	prefix: string,
	bytes: Uint8Array,
): Buffer =>
	sign(
		null,
		Buffer.concat([Buffer.from(prefix, "utf8"), bytes]),
		signer.privateKey,
	);

const toBytes = (content: string | Uint8Array): Uint8Array =>
	typeof content === "string" ? Buffer.from(content, "utf8") : content;

/**
 * A license key signed by `signer`. `fields` change the default payload (an
 * `undefined` field is left out). `raw` signs those bytes instead of a JSON
 * payload; `bom` puts a byte-order mark before the JSON; `prefix` signs with
 * another family's prefix.
 */
export function signTestLicense(
	signer: TestSigner,
	fields: Readonly<Record<string, unknown>> = {},
	options: { raw?: string | Uint8Array; bom?: boolean; prefix?: string } = {},
): string {
	const json = JSON.stringify({
		v: 1,
		kid: signer.kid,
		id: "lic-test-1",
		edition: "pro",
		buyer: "Test Buyer",
		issuedAt: "2026-01-01",
		updatesUntil: "2027-01-01",
		...fields,
	});
	const payload =
		options.raw !== undefined
			? toBytes(options.raw)
			: Buffer.from(options.bom ? `﻿${json}` : json, "utf8");
	const signature = signed(
		signer,
		options.prefix ?? SIGNED_PREFIX.license,
		payload,
	);
	return `${LICENSE_HEAD}.${Buffer.from(payload).toString("base64url")}.${signature.toString("base64url")}`;
}

/**
 * A `.ocicatmod` signed by `signer`. `files` default to one server file; the
 * manifest lists them with their sha256, and `manifest` changes or adds any
 * field (its `files` replaces the computed list). `raw` signs those bytes
 * instead of a JSON manifest; `prefix` signs with another family's prefix.
 */
export function packTestModule(
	signer: TestSigner,
	input: {
		files?: Readonly<Record<string, string | Uint8Array>>;
		manifest?: Readonly<Record<string, unknown>>;
		raw?: string;
		prefix?: string;
	} = {},
): Uint8Array {
	const files = Object.entries(
		input.files ?? { "server.mjs": "export default {};\n" },
	).map(([path, content]) => [path, toBytes(content)] as const);
	const manifest =
		input.raw !== undefined
			? Buffer.from(input.raw, "utf8")
			: Buffer.from(
					JSON.stringify({
						kid: signer.kid,
						id: "sample",
						version: "1.0.0",
						ocicat: "0.0",
						apiVersion: HOST_API_VERSION,
						publishedAt: "2026-11-01",
						server: "server.mjs",
						files: Object.fromEntries(
							files.map(([path, bytes]) => [
								path,
								createHash("sha256").update(bytes).digest("hex"),
							]),
						),
						...input.manifest,
					}),
					"utf8",
				);
	const signature = signed(
		signer,
		input.prefix ?? SIGNED_PREFIX.module,
		manifest,
	);
	const archive = {
		format: 1,
		manifest: manifest.toString("base64"),
		signature: signature.toString("base64"),
		files: Object.fromEntries(
			files.map(([path, bytes]) => [
				path,
				Buffer.from(bytes).toString("base64"),
			]),
		),
	};
	return new Uint8Array(Buffer.from(JSON.stringify(archive), "utf8"));
}
