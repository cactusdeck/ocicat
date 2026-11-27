import { runPulso } from "../boot";
import { kidOf, type TrustedKey, type TrustedKeys } from "../license/keys";

// The server's entry for the end-to-end tests, and only for them: Pulso as
// `main.ts` starts it, but trusting the public keys of the run's ephemeral
// pairs, read from PULSO_E2E_TRUSTED_KEYS (JSON `{ license: [{kid,
// publicKey}], module: [...] }`). Only `e2e/run.mjs` compiles it (into
// e2e/.build/); `scripts/build.mjs`, the image and `config.ts` never name it
// or its variable (`mainE2e.test.ts`), so a shipped Pulso trusts nothing but
// its compiled `TRUSTED_KEYS`.

const VARIABLE = "PULSO_E2E_TRUSTED_KEYS";

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

function keyList(value: unknown, family: string): TrustedKey[] {
	if (!Array.isArray(value))
		return fail(`${VARIABLE}: "${family}" no es una lista.`);
	return value.map((entry: unknown) => {
		const { kid, publicKey } = (entry ?? {}) as Record<string, unknown>;
		if (typeof kid !== "string" || typeof publicKey !== "string")
			return fail(
				`${VARIABLE}: una clave de "${family}" no es {kid, publicKey}.`,
			);
		let own: string;
		try {
			own = kidOf(publicKey);
		} catch {
			return fail(`${VARIABLE}: una clave de "${family}" no es Ed25519.`);
		}
		if (own !== kid)
			return fail(`${VARIABLE}: el kid ${kid} no es el de su clave pública.`);
		return { kid, publicKey };
	});
}

/** The keys of the run: public halves only, as `TRUSTED_KEYS` lists them. */
function trustedKeys(text: string | undefined): TrustedKeys {
	if (!text)
		return fail(`Falta ${VARIABLE}: esta entrada es solo para la e2e.`);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return fail(`${VARIABLE} no es JSON.`);
	}
	const { license, module } = (parsed ?? {}) as Record<string, unknown>;
	return {
		license: keyList(license, "license"),
		module: keyList(module, "module"),
	};
}

runPulso(process.env, {
	trustedKeys: trustedKeys(process.env[VARIABLE]),
}).catch((err: unknown) => {
	console.error(err);
	process.exit(1);
});
