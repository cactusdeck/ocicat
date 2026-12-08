import {
	MCP_TOOL_INPUTS,
	PulsoError,
	type Text,
	z,
} from "@cactusdeck/pulso-shared";
import type { ExtensionTool } from "./types";

/** A tool's final name. */
const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;

/** A tool of the active extension, copied when it was activated. */
export type ModuleTool = {
	/** Final: `<id with _>_<name>`, never one of Community's. */
	name: string;
	description: string;
	write: boolean;
	destructive: boolean;
	/** The module's schema: only ever run through `mcp/moduleTools.ts`. */
	input: ExtensionTool["input"];
	/**
	 * What `tools/list` shows and the SDK checks: the same JSON Schema, with
	 * none of the module's code in it. The SDK hands a client the message of
	 * whatever a schema throws, so the real one is never given to it.
	 */
	listed: z.ZodObject;
	run: ExtensionTool["run"];
};

/** Why what `setup` returned is refused; `what` as a plain string is the same in both. */
export function invalidParts(what: Text | string): Text {
	const { es, en } = typeof what === "string" ? { es: what, en: what } : what;
	return {
		es: `La extensión devolvió piezas no válidas: ${es}.`,
		en: `The extension returned invalid parts: ${en}.`,
	};
}

/**
 * `tools` as they will serve, copied and checked: throws, naming the tool, on
 * anything `tools/list` or a call could not serve.
 */
export function plannedTools(id: string, tools: unknown): ModuleTool[] {
	if (tools === undefined) return [];
	const bad = (what: Text): never => {
		throw new PulsoError("validation", invalidParts(what));
	};
	if (!Array.isArray(tools))
		return bad({ es: "tools no es una lista", en: "tools is not a list" });
	const names = new Set<string>();
	return tools.map((item: unknown): ModuleTool => {
		if (typeof item !== "object" || item === null)
			return bad({
				es: "tools lleva algo que no es una herramienta",
				en: "tools holds something that is not a tool",
			});
		const given = item as Record<string, unknown>;
		const { name: short, description, write, destructive, input, run } = given;
		if (typeof short !== "string" || short === "")
			return bad({
				es: "una herramienta no tiene nombre",
				en: "a tool has no name",
			});
		const name = `${id}_${short}`;
		const wrong = (what: Text) =>
			bad({
				es: `la herramienta «${name}» ${what.es}`,
				en: `the tool “${name}” ${what.en}`,
			});
		if (!TOOL_NAME.test(name))
			return wrong({
				es: "no es un nombre válido (minúsculas, cifras y guion bajo; 64 como máximo, con el id)",
				en: "is not a valid name (lowercase letters, digits and underscore; 64 at most, with the id)",
			});
		if (Object.hasOwn(MCP_TOOL_INPUTS, name))
			return wrong({
				es: "ya es una herramienta de Pulso",
				en: "is already a Pulso tool",
			});
		if (names.has(name))
			return wrong({ es: "está repetida", en: "is repeated" });
		names.add(name);
		if (typeof description !== "string")
			return wrong({ es: "no tiene descripción", en: "has no description" });
		if (typeof write !== "boolean")
			return wrong({
				es: "no dice si escribe (write)",
				en: "does not say whether it writes (write)",
			});
		if (destructive !== undefined && typeof destructive !== "boolean")
			return wrong({
				es: "trae un destructive que no es booleano",
				en: "has a destructive that is not a boolean",
			});
		if (typeof run !== "function")
			return wrong({ es: "no tiene run", en: "has no run" });
		const schema = input as ExtensionTool["input"] | undefined;
		if (
			schema?._zod?.def?.type !== "object" ||
			typeof schema.safeParseAsync !== "function"
		)
			return wrong({
				es: "no trae un z.object de host.lib.z como input",
				en: "does not have a z.object of host.lib.z as input",
			});
		return {
			name,
			description,
			write,
			destructive: destructive === true,
			input: schema,
			listed:
				listedSchema(schema) ??
				wrong({
					es: "trae un input que no cabe en JSON Schema",
					en: "has an input that JSON Schema cannot describe",
				}),
			run: run.bind(item) as ExtensionTool["run"],
		};
	});
}

/** An object that takes anything and reads as `input` in `tools/list`; `null` when JSON Schema cannot say it. */
function listedSchema(input: ExtensionTool["input"]): z.ZodObject | null {
	let json: Record<string, unknown>;
	try {
		// The same conversion the SDK makes for `tools/list`.
		json = {
			...z.toJSONSchema(input, { io: "input", target: "draft-7" }),
		};
	} catch {
		return null;
	}
	// A `$ref` at the root (a schema registered with an id) is no object to a client.
	if (json.type !== "object") return null;
	// `id` is the registry's key, and the SDK adds its own `$schema`.
	const { $schema: _dialect, id: _id, ...said } = json;
	return z.looseObject({}).meta(said);
}
