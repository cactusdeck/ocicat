import { runOcicat } from "./boot";
import { TRUSTED_KEYS } from "./license/keys";

// The server's entry: the one file that reads `process.env`. This build's
// trusted keys are compiled in (`license/keys.ts`); no variable adds others.
runOcicat(process.env, { trustedKeys: TRUSTED_KEYS }).catch((err: unknown) => {
	console.error(err);
	process.exit(1);
});
