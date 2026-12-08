import { PulsoError } from "@cactusdeck/pulso-shared";

// What Pulso itself answers to a call it will not run, the same on the wire
// and through `host.mcp.run`, in both languages: `errorText` says it in the
// client's.

export const readOnlyToken = () =>
	new PulsoError("forbidden", {
		es: "Tu token es de solo lectura y esta herramienta modifica datos.",
		en: "Your token is read-only and this tool changes data.",
	});

export const deleteNotAllowed = () =>
	new PulsoError("forbidden", {
		es: "Tu espacio de trabajo no permite borrar tareas desde el MCP. Un administrador puede activarlo en los ajustes.",
		en: "Your workspace does not allow deleting tasks from the MCP. An admin can turn it on in the settings.",
	});

export const unknownTool = () =>
	new PulsoError("not_found", {
		es: "Esa herramienta no existe o ya no está disponible",
		en: "That tool does not exist or is no longer available",
	});

/** Arguments that fail a tool's schema: the first issue and its field. */
export function invalidArguments(
	issues: readonly { message: string; path: readonly PropertyKey[] }[],
): PulsoError {
	const first = issues[0];
	const why = first ? ` (${first.message})` : "";
	const field = first?.path.map(String).join(".");
	return new PulsoError(
		"validation",
		{
			es: `argumentos no válidos${why}`,
			en: `invalid arguments${why}`,
		},
		field ? { field } : {},
	);
}
