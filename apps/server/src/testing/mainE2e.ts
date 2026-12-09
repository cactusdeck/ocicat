import { runOcicat } from "../boot";
import { kidOf, type TrustedKey, type TrustedKeys } from "../license/keys";

// The server's entry for the end-to-end tests, and only for them: Ocicat as
// `main.ts` starts it, but trusting the public keys of the run's ephemeral
// pairs, read from OCICAT_E2E_TRUSTED_KEYS (JSON `{ license: [{kid,
// publicKey}], module: [...] }`). Only `e2e/run.mjs` compiles it (into
// e2e/.build/); `scripts/build.mjs`, the image and `config.ts` never name it
// or its variable (`mainE2e.test.ts`), so a shipped Ocicat trusts nothing but
// its compiled `TRUSTED_KEYS`.

const VARIABLE = "OCICAT_E2E_TRUSTED_KEYS";

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

function keyList(value: unknown, family: string): TrustedKey[] {
	if (!Array.isArray(value))
		return fail(`${VARIABLE}: "${family}" is not a list.`);
	return value.map((entry: unknown) => {
		const { kid, publicKey } = (entry ?? {}) as Record<string, unknown>;
		if (typeof kid !== "string" || typeof publicKey !== "string")
			return fail(`${VARIABLE}: a key of "${family}" is not {kid, publicKey}.`);
		let own: string;
		try {
			own = kidOf(publicKey);
		} catch {
			return fail(`${VARIABLE}: a key of "${family}" is not Ed25519.`);
		}
		if (own !== kid)
			return fail(
				`${VARIABLE}: the kid ${kid} is not the one of its public key.`,
			);
		return { kid, publicKey };
	});
}

/** The keys of the run: public halves only, as `TRUSTED_KEYS` lists them. */
function trustedKeys(text: string | undefined): TrustedKeys {
	if (!text)
		return fail(`${VARIABLE} is missing: this entry is only for the e2e.`);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return fail(`${VARIABLE} is not JSON.`);
	}
	const { license, module } = (parsed ?? {}) as Record<string, unknown>;
	return {
		license: keyList(license, "license"),
		module: keyList(module, "module"),
	};
}

runOcicat(process.env, {
	trustedKeys: trustedKeys(process.env[VARIABLE]),
}).catch((err: unknown) => {
	console.error(err);
	process.exit(1);
});
