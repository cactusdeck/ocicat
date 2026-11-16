/** What a failed reference offers instead: at most `REF_VALID_MAX`, each `{ id, name, hint }`. */
export const REF_VALID_MAX = 20;

export interface RefOption {
	id: string;
	name: string;
	hint: string;
}

/** `a***@x.com` (`***@x.com` when the local part is one character); agents have no e-mail. */
export function maskEmail(email: string | null): string {
	if (email === null) return "agent";
	const at = email.lastIndexOf("@");
	if (at < 1) return "***";
	// Code points, so an emoji is never cut in half.
	const local = [...email.slice(0, at)];
	const shown = local.length > 1 ? local[0] : "";
	return `${shown}***${email.slice(at)}`;
}
