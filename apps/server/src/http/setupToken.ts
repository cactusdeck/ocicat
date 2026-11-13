import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type Config, isLocalOrigin } from "../config";

/** The in-memory secret that lets the first person configure a fresh instance. */
export type SetupGate = {
	/** Whether `POST /setup` must carry the token. */
	required(): boolean;
	/** Constant-time check of whatever the client sent; false for anything but the token. */
	verify(candidate: unknown): boolean;
	/** Forget the token (setup finished): it can never be used again. */
	close(): void;
};

const digest = (value: string) => createHash("sha256").update(value).digest();

export function createSetupGate(token: string | null): SetupGate {
	let current = token;
	return {
		required: () => current !== null,
		verify: (candidate) =>
			current !== null &&
			typeof candidate === "string" &&
			timingSafeEqual(digest(candidate), digest(current)),
		close: () => {
			current = null;
		},
	};
}

/**
 * A fresh random token while the instance is not set up, or null when none is
 * needed: already configured, or the public URL is localhost (development).
 * Generated at every boot and never stored.
 */
export function setupTokenFor(
	config: Pick<Config, "publicUrl">,
	setupDone: boolean,
): string | null {
	if (setupDone || isLocalOrigin(config.publicUrl)) return null;
	return randomBytes(24).toString("base64url");
}
