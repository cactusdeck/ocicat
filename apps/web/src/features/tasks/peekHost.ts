/**
 * Where a task can be opened in the sheet from outside a list or a board (the toast after creating
 * one, from the palette): each `PeekProvider` on screen registers itself; the last one wins.
 */
type Host = (ref: string) => void;

const hosts: Host[] = [];

/** Adds a host; the function it returns takes it away again. */
export function registerPeekHost(open: Host): () => void {
	hosts.push(open);
	return () => {
		const at = hosts.lastIndexOf(open);
		if (at >= 0) hosts.splice(at, 1);
	};
}

/** Opens `ref` in the sheet of the screen, or calls `fallback` where there is none. */
export function openTaskSheet(ref: string, fallback: () => void): void {
	const host = hosts.at(-1);
	if (host) host(ref);
	else fallback();
}
