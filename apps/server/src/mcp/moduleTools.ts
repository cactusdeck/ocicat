import { tokenStillValid } from "@cactusdeck/pulso-core";
import { PulsoError, unauthenticated } from "@cactusdeck/pulso-shared";
import type {
	McpServer,
	RegisteredTool,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { Abandoned, untilAbandoned } from "../extensions/abandon";
import type { ExtensionCall, ExtensionHost } from "../extensions/host";
import type { ModuleTool } from "../extensions/tools";
import { moduleError } from "../http/moduleTraffic";
import { thrownMessage } from "../thrown";
import { pick, type ToolReply } from "./format";
import { invalidArguments, readOnlyToken, unknownTool } from "./refusals";
import type { Call } from "./tools";

// The boundary between Pulso's MCP and a module: what it is handed is a copy,
// what it throws stays in the log, and none of it outlasts its deactivation.

/** What MCP needs of the extension host. */
export type ToolHost = Pick<
	ExtensionHost,
	"enter" | "tools" | "onChange" | "mcpName"
>;

/** A module failed. The details are in the log: `errorText` words it as any unexpected error. */
export class ModuleFailed extends Error {}

/**
 * Runs `work`, the module's, against the host giving up on it. Its failure, a
 * `PulsoError` included, becomes `ModuleFailed`.
 */
async function guarded<T>(
	ext: ExtensionCall,
	call: Call,
	what: string,
	work: () => T | Promise<T>,
): Promise<T> {
	try {
		return await untilAbandoned(ext, async () => {
			try {
				return await work();
			} catch (thrown) {
				const message = thrownMessage(moduleError(ext.ext.id, thrown));
				call.ctx.log.warn(`[ext:${ext.ext.id}] falló ${what}: ${message}`);
				throw new ModuleFailed();
			}
		});
	} catch (err) {
		if (!(err instanceof Abandoned)) throw err;
		throw new PulsoError(
			"timeout",
			pick(
				call.locale,
				"La extensión se desactivó antes de terminar. Comprueba si el cambio se hizo antes de repetirlo.",
				"The extension was turned off before it finished. Check whether the change was made before repeating it.",
			),
		);
	}
}

/**
 * A module was awaited since the token was checked: it must still work (not
 * revoked, not expired) right before anything runs.
 */
export async function assertTokenWorks(call: Call): Promise<void> {
	const { ctx, actor } = call;
	const token = actor.kind === "user" ? actor.token : undefined;
	if (
		actor.kind !== "user" ||
		!token ||
		!(await tokenStillValid(ctx, token.id, actor.userId))
	)
		throw unauthenticated();
}

/** `call` as a module gets it: who calls is its own copy. */
const forModule = (call: Call): Call => ({
	...call,
	actor: structuredClone(call.actor),
});

/** A module's reply, rebuilt from what a reply is made of; anything else is the module's failure. */
function replyOf(value: unknown): ToolReply {
	const { content, isError } = (value ?? {}) as Record<string, unknown>;
	if (
		!Array.isArray(content) ||
		(isError !== undefined && typeof isError !== "boolean")
	)
		throw new Error("no devolvió una respuesta de herramienta");
	return {
		content: content.map((item: unknown) => {
			const { type, text } = (item ?? {}) as Record<string, unknown>;
			if (type !== "text" || typeof text !== "string")
				throw new Error("devolvió contenido que no es texto");
			return { type, text };
		}),
		...(isError ? { isError } : {}),
	};
}

/**
 * What `beforeTool` answers instead of the tool, or `null` to go on. Whatever
 * is not a clear `proceed` stops the call.
 */
export async function heldBack(
	ext: ExtensionCall,
	q: { name: string; input: unknown; write: boolean; call: Call },
): Promise<ToolReply | null> {
	const { beforeTool } = ext;
	if (!beforeTool) return null;
	return guarded(ext, q.call, `beforeTool de «${q.name}»`, async () => {
		const decided: unknown = await beforeTool({
			...q,
			input: structuredClone(q.input),
			call: forModule(q.call),
		});
		const { proceed, reply } = (decided ?? {}) as Record<string, unknown>;
		if (proceed === true) return null;
		if (proceed === false) return replyOf(reply);
		throw new Error("no dijo si la llamada sigue");
	});
}

/**
 * Runs the tool `name` of the activation behind `ext`: its schema, then (with
 * `hook`) `beforeTool`, which gets the arguments as they came so that
 * `host.mcp.run` takes them back, then the token again, then the tool.
 */
export async function runModuleTool(
	ext: ExtensionCall | null,
	q: { name: string; input: unknown; call: Call },
	{ hook }: { hook: boolean },
): Promise<ToolReply> {
	const { name, input, call } = q;
	const tool = ext?.tools.get(name);
	if (!ext || !tool) throw unknownTool(call.locale);
	const token = call.actor.kind === "user" ? call.actor.token : undefined;
	// Again here: the tool may come from another activation than the list.
	if (tool.write && token?.scope !== "write") throw readOnlyToken(call.locale);
	const what = `la herramienta «${name}»`;
	const checked = await guarded(ext, call, what, async () => {
		const parsed = await tool.input.safeParseAsync(input);
		if (parsed.success) return { ok: true as const, data: parsed.data };
		// Read here: the module's schema made these, and reading them may throw.
		const issues = parsed.error.issues.map(({ message, path }) => ({
			message: String(message),
			path: path.map(String),
		}));
		return { ok: false as const, issues };
	});
	if (!checked.ok) throw invalidArguments(checked.issues, call.locale);
	if (hook) {
		const held = await heldBack(ext, { name, input, write: tool.write, call });
		if (held) return held;
	}
	await assertTokenWorks(call);
	return guarded(ext, call, what, async () =>
		replyOf(await tool.run(checked.data, forModule(call))),
	);
}

/**
 * One session's copy of the active extension's tools. `sync()` follows the
 * host; the SDK tells the client `tools/list_changed` for each one that comes
 * or goes.
 */
export function sessionModuleTools(options: {
	server: McpServer;
	extensions: ToolHost | undefined;
	scope: "read" | "write";
	/** The callback the SDK gets for a tool. */
	handler(name: string): unknown;
}): { sync(): void } {
	const { server, extensions, scope, handler } = options;
	let shown: readonly ModuleTool[] | undefined;
	let handles: RegisteredTool[] = [];
	return {
		sync() {
			const wanted = extensions?.tools();
			if (wanted === shown) return;
			shown = wanted;
			for (const handle of handles) handle.remove();
			handles = [];
			for (const tool of wanted ?? []) {
				const handle = server.registerTool(
					tool.name,
					{
						description: tool.description,
						inputSchema: tool.listed as never,
						annotations: {
							readOnlyHint: !tool.write,
							destructiveHint: tool.destructive,
							openWorldHint: false,
						},
					},
					handler(tool.name) as never,
				);
				handles.push(handle);
				if (tool.write && scope === "read") handle.disable();
			}
		},
	};
}
