import { MCP_TOOL_INPUTS, z } from "@cactusdeck/pulso-shared";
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

/**
 * `tools` as they will serve, copied and checked: throws, naming the tool, on
 * anything `tools/list` or a call could not serve.
 */
export function plannedTools(id: string, tools: unknown): ModuleTool[] {
	if (tools === undefined) return [];
	const bad = (what: string): never => {
		throw new Error(`La extensión devolvió piezas no válidas: ${what}.`);
	};
	if (!Array.isArray(tools)) return bad("tools no es una lista");
	const names = new Set<string>();
	return tools.map((item: unknown): ModuleTool => {
		if (typeof item !== "object" || item === null)
			return bad("tools lleva algo que no es una herramienta");
		const given = item as Record<string, unknown>;
		const { name: short, description, write, destructive, input, run } = given;
		if (typeof short !== "string" || short === "")
			return bad("una herramienta no tiene nombre");
		const name = `${id.replaceAll("-", "_")}_${short}`;
		const wrong = (what: string) => bad(`la herramienta «${name}» ${what}`);
		if (!TOOL_NAME.test(name))
			return wrong(
				"no es un nombre válido (minúsculas, cifras y guion bajo; 64 como máximo, con el id)",
			);
		if (Object.hasOwn(MCP_TOOL_INPUTS, name))
			return wrong("ya es una herramienta de Pulso");
		if (names.has(name)) return wrong("está repetida");
		names.add(name);
		if (typeof description !== "string") return wrong("no tiene descripción");
		if (typeof write !== "boolean") return wrong("no dice si escribe (write)");
		if (destructive !== undefined && typeof destructive !== "boolean")
			return wrong("trae un destructive que no es booleano");
		if (typeof run !== "function") return wrong("no tiene run");
		const schema = input as ExtensionTool["input"] | undefined;
		if (
			schema?._zod?.def?.type !== "object" ||
			typeof schema.safeParseAsync !== "function"
		)
			return wrong("no trae un z.object de host.lib.z como input");
		return {
			name,
			description,
			write,
			destructive: destructive === true,
			input: schema,
			listed:
				listedSchema(schema) ??
				wrong("trae un input que no cabe en JSON Schema"),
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
