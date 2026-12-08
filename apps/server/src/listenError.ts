/** One-line message for a failed `listen`, or `null` if it is not a known case. */
export function listenErrorMessage(err: unknown, port: number): string | null {
	const code = (err as { code?: unknown } | null)?.code;
	if (code === "EADDRINUSE") {
		return `Port ${port} is already in use. Change PORT or stop the other program.`;
	}
	if (code === "EACCES") return `No permission to use port ${port}.`;
	return null;
}
