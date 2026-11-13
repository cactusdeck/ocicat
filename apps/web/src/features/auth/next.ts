/** `next` is honored only when it is an internal path: starts with one `/`, never `//` or `/\`. */
export function safeNext(value: string | null | undefined): string | null {
	if (!value?.startsWith("/")) return null;
	if (value.startsWith("//") || value.startsWith("/\\")) return null;
	return value;
}

export function loginUrl(next: string): string {
	return `/login?next=${encodeURIComponent(next)}`;
}
