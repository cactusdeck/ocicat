import { createHash, randomBytes } from "node:crypto";

/** A PKCE pair (RFC 7636, S256) for tests. */
export function pkcePair(): { verifier: string; challenge: string } {
	const verifier = randomBytes(32).toString("base64url");
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	return { verifier, challenge };
}
