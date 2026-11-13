/** One-line Spanish message for a failed `listen`, or `null` if it is not a known case. */
export function listenErrorMessage(err: unknown, port: number): string | null {
	const code = (err as { code?: unknown } | null)?.code;
	if (code === "EADDRINUSE") {
		return `El puerto ${port} ya está en uso. Cambia PORT o detén el otro programa.`;
	}
	if (code === "EACCES") return `No hay permiso para usar el puerto ${port}.`;
	return null;
}
