import type {
	Ctx,
	Dialect,
	ExtensionHooks,
	FileStore,
	Migration,
	Policy,
} from "@cactusdeck/pulso-core";
import type { z } from "@cactusdeck/pulso-shared";
import type { Hono } from "hono";
import type { JobStep } from "../jobs";
import type { ToolReply } from "../mcp/format";
import type { Call } from "../mcp/tools";

/**
 * The version of the contract below. An extension built for another one is
 * left `incompatible` and never set up.
 */
export const HOST_API_VERSION = 1;

/**
 * What an extension receives in `setup`: this process's one `ctx` (the same
 * object, so the same write queue; nothing is hidden, the module runs in the
 * same process) and the host's own copies of core, shared and the libraries a
 * module must not bring twice.
 */
export interface HostApi {
	apiVersion: 1;
	pulsoVersion: string;
	dialect: Dialect;
	ctx: Ctx;
	core: typeof import("@cactusdeck/pulso-core");
	shared: typeof import("@cactusdeck/pulso-shared");
	lib: {
		z: typeof z;
		Hono: typeof import("hono").Hono;
		drizzle: {
			orm: typeof import("drizzle-orm");
			sqlite: typeof import("drizzle-orm/sqlite-core");
			pg: typeof import("drizzle-orm/pg-core");
		};
	};
	/**
	 * The extension's own files: keys are lowercase UUIDs, stored as
	 * `ext/<id>/<key>`, which the orphan sweep never touches. Use this, never
	 * `ctx.files` with a UUID key (the sweep would delete it).
	 */
	files: FileStore;
	/** Lines prefixed with `[ext:<id>]`. */
	log: {
		info(message: string): void;
		warn(message: string): void;
		error(message: string): void;
	};
	// Task 3 adds `auth.signIn`, task 4 `mcp.run`.
}

/** A sign-in button of the extension (served by its routes). */
export type LoginMethod = {
	id: string;
	label: { es: string; en: string };
	/** Relative to `/api/v1/ext/<id>/`. */
	path: string;
};

/** An MCP tool of the extension; its final name is `<id with _>_<name>`. */
export interface ExtensionTool {
	name: string;
	description: string;
	input: z.ZodObject;
	write: boolean;
	destructive?: boolean;
	run(input: unknown, call: Call): Promise<ToolReply>;
}

/** Runs before every tool call, Community's and the extension's. */
export type BeforeTool = (q: {
	name: string;
	input: unknown;
	write: boolean;
	call: Call;
}) => Promise<{ proceed: true } | { proceed: false; reply: ToolReply }>;

/** How the extension changes the installation's brand. */
export interface BrandParts {
	/** `true` by default. */
	showPoweredBy?: boolean;
	/** `null` = no footer. */
	mailFooter?: (locale: "es" | "en") => string | null;
	mail?: (q: {
		template: string;
		locale: "es" | "en";
		vars: Record<string, string>;
	}) => Promise<{ subject: string; html: string; text: string } | null>;
	/** Appended to `/theme.css`. */
	css?: () => Promise<string>;
	/** The MCP server's name; "pulso" by default. */
	mcpName?: string;
}

/**
 * What `setup` returns. Every piece is optional; the host plugs each one into
 * its seam and takes it out again on deactivation, leaving the data.
 */
export interface ExtensionParts {
	/**
	 * Per dialect, oldest first: one statement per breakpoint, of the kinds
	 * `core/db/extensionSql.ts` lists, on tables `ext_<id with _>_*` only and
	 * with no foreign key to any other. Absent counts as empty: a database
	 * this module migrated then refuses it, as data of a newer version.
	 */
	migrations?: Record<Dialect, readonly Migration[]>;
	/**
	 * Decides `ext.*` actions (Community denies them all); `next()` for the
	 * rest. Not asked any more once the extension is unplugged.
	 */
	policy?: Policy;
	/** Listeners: copied into `ctx.hooks` and removed by identity. */
	hooks?: Partial<
		Pick<ExtensionHooks, "taskEvents" | "adminEvents" | "afterCommit">
	>;
	/**
	 * `ext.<id>.*` actions a token may perform (anything else is dropped). One
	 * in both lists counts as `write` only.
	 */
	tokenActions?: { read?: readonly string[]; write?: readonly string[] };
	/**
	 * Housekeeping steps, run with Pulso's; a failure is logged, never fatal.
	 * None starts once unplugged; `dispose` waits for one in flight.
	 */
	maintenance?: JobStep[];
	/**
	 * The extension's own loops: started once plugged in (it is already active
	 * for requests and watchers), stopped before unplugging.
	 */
	start?(): Promise<void>;
	stop?(): Promise<void>;
	/** Served under `/api/v1/ext/<id>/` (task 3). */
	routes?: Hono;
	/** Of `routes`, the ones a token may call, relative to `/api/v1/ext/<id>/` (task 3). */
	bearerRules?: Array<[method: string, path: string]>;
	/** Sign-in buttons (task 3). */
	loginMethods?: LoginMethod[];
	/** The web chunk, served to signed-in sessions only (task 3). */
	web?: {
		entry: string;
		asset(path: string): Promise<{ body: Uint8Array; type: string } | null>;
	};
	/** MCP tools and the pre-call hook (task 4). */
	tools?: ExtensionTool[];
	beforeTool?: BeforeTool;
	/** Brand (task 5). */
	brand?: BrandParts;
	/** Last call: release whatever `setup` took. */
	dispose?(): Promise<void>;
}

/** A module as the host receives it (already imported). */
export interface Extension {
	id: string;
	version: string;
	apiVersion: number;
	setup(host: HostApi): Promise<ExtensionParts>;
}

export type ExtensionStatus =
	| { state: "none" }
	| { state: "active"; id: string; version: string }
	| {
			state: "failed" | "incompatible";
			id: string;
			version: string;
			message: string;
	  };
