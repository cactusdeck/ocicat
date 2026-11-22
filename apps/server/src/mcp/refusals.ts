import { PulsoError } from "@cactusdeck/pulso-shared";
import { type McpLocale, pick } from "./format";

// What Pulso itself answers to a call it will not run, the same on the wire
// and through `host.mcp.run`.

export const readOnlyToken = (locale: McpLocale) =>
	new PulsoError(
		"forbidden",
		pick(
			locale,
			"Tu token es de solo lectura y esta herramienta modifica datos.",
			"Your token is read-only and this tool changes data.",
		),
	);

export const deleteNotAllowed = (locale: McpLocale) =>
	new PulsoError(
		"forbidden",
		pick(
			locale,
			"Tu espacio de trabajo no permite borrar tareas desde el MCP. Un administrador puede activarlo en los ajustes.",
			"Your workspace does not allow deleting tasks from the MCP. An admin can turn it on in the settings.",
		),
	);

export const unknownTool = (locale: McpLocale) =>
	new PulsoError(
		"not_found",
		pick(
			locale,
			"Esa herramienta no existe o ya no está disponible",
			"That tool does not exist or is no longer available",
		),
	);

/** Arguments that fail a tool's schema: the first issue and its field. */
export function invalidArguments(
	issues: readonly { message: string; path: readonly PropertyKey[] }[],
	locale: McpLocale,
): PulsoError {
	const first = issues[0];
	const why = pick(locale, "argumentos no válidos", "invalid arguments");
	const field = first?.path.map(String).join(".");
	return new PulsoError(
		"validation",
		first ? `${why} (${first.message})` : why,
		field ? { field } : {},
	);
}
