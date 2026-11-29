import {
	TOKEN_WRITES_PAUSED,
	TOKEN_WRITES_PAUSED_REASON,
} from "@cactusdeck/pulso-core";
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

/**
 * Core's refusal of a token write while the workspace's token write pause is
 * in force (`details.reason`), said in the client's language.
 */
export const tokenWritesPaused = (locale: McpLocale) =>
	new PulsoError(
		"forbidden",
		pick(
			locale,
			TOKEN_WRITES_PAUSED,
			"Token writes are paused in this workspace: the extension that controls them is missing. An admin can resume them in Settings → Agents and MCP.",
		),
		{ reason: TOKEN_WRITES_PAUSED_REASON },
	);

/** Core's refusals that `inClientLanguage` words again, by `details.reason`. */
const BY_REASON: Record<string, (locale: McpLocale) => PulsoError> = {
	[TOKEN_WRITES_PAUSED_REASON]: tokenWritesPaused,
};

/** `err` in the client's language when core marked it with a reason this file words; else `err`. */
export function inClientLanguage(err: unknown, locale: McpLocale): unknown {
	if (!(err instanceof PulsoError)) return err;
	const reason = err.details?.reason;
	const word =
		typeof reason === "string" && Object.hasOwn(BY_REASON, reason)
			? BY_REASON[reason]
			: undefined;
	return word ? word(locale) : err;
}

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
