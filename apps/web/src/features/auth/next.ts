/** Control characters and backslashes: browsers treat `/\\evil.com` and `/\t/evil.com` like `//evil.com`. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const UNSAFE = /[\u0000-\u001f\u007f\\]/;

/**
 * `next` is honored only when it is an internal path: it starts with one `/`, has no control
 * characters or backslashes (also after percent-decoding, which is how `/%09/evil.com` hides
 * one), and resolves to this origin.
 */
export function safeNext(value: string | null | undefined): string | null {
	if (!value?.startsWith("/")) return null;
	let decoded: string;
	try {
		decoded = decodeURIComponent(value);
	} catch {
		return null;
	}
	for (const form of [value, decoded]) {
		if (UNSAFE.test(form) || form.startsWith("//")) return null;
	}
	try {
		const origin = window.location.origin;
		if (new URL(value, origin).origin !== origin) return null;
	} catch {
		return null;
	}
	return value;
}

export function loginUrl(next: string): string {
	return `/login?next=${encodeURIComponent(next)}`;
}

/**
 * Paths the server answers itself (the OAuth authorize step): the router does not know
 * them, so the browser has to load them.
 */
export function isServerPath(next: string | null): next is string {
	return next?.startsWith("/oauth/") === true;
}
