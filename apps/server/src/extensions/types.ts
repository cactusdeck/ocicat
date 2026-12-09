import type {
	Actor,
	BrandHooks,
	Ctx,
	Dialect,
	ExtensionHooks,
	FileStore,
	Migration,
	Policy,
	Tx,
} from "@cactusdeck/pulso-core";
import type { Text, z } from "@cactusdeck/pulso-shared";
import type { Context, Hono } from "hono";
import type { JobStep } from "../jobs";
import type { ToolReply } from "../mcp/format";
import type { Call } from "../mcp/tools";

/**
 * The version of the contract below. An extension built for another one is
 * left `incompatible` and never set up.
 */
export const HOST_API_VERSION = 1;

/**
 * The environment of an extension's routes. `actor` is who is calling, the
 * module's own copy (`null` is nobody; what they may do is the module's to
 * decide): changing it changes nothing in Pulso. `clientIp` is the caller's
 * address as Pulso trusts it (`PULSO_TRUST_PROXY`; IPv6 by /64), for the
 * module's own limits: `X-Forwarded-For` is whatever the caller wrote.
 */
export type ExtEnv = { Bindings: { actor: Actor | null; clientIp: string } };

/** An extension's app: typed with `ExtEnv`, or a plain one that never reads the actor. */
export type ExtRoutes = Hono<ExtEnv> | Hono;

/**
 * What an extension receives in `setup`: this process's one `ctx` (the same
 * object, so the same write queue; nothing is hidden, the module runs in the
 * same process) and the host's own copies of core, shared and the libraries a
 * module must not bring twice.
 */
export interface HostApi {
	apiVersion: 1;
	ocicatVersion: string;
	dialect: Dialect;
	/**
	 * The installation's public address: `PULSO_PUBLIC_URL` as Pulso reads it,
	 * an origin with no trailing slash (`https://pulso.example.com`). The
	 * addresses the extension gives out for its routes start here, never with
	 * the `Host` a request carries.
	 */
	publicUrl: string;
	ctx: Ctx;
	core: typeof import("@cactusdeck/pulso-core");
	/**
	 * Pulso's shared code. An error a person reads is given in both languages,
	 * `new host.shared.PulsoError(code, { es, en })`: Pulso answers each request
	 * in its language (`Accept-Language`, English without one; an MCP call in
	 * the token owner's). A plain string is served unchanged in both.
	 */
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
	auth: {
		/**
		 * The name of the session cookie at this installation, from `publicUrl`:
		 * `__Host-ocicat_session` on https, `ocicat_session` on http (localhost).
		 * The one `signIn` sets on the response it returns. A module never
		 * receives this cookie (under either name) on its routes.
		 */
		sessionCookie: string;
		/**
		 * Signs `userId` in on the response of `c`, a context of the extension's
		 * routes: a new session and its cookie, the caller's own session closed,
		 * and a redirect to `next` (an in-app path, else `/`). Return what it
		 * returns. Who is calling is what Pulso recorded for `c.req.raw`, not
		 * `c.env`: a nested app must get that same `Request`, and answer before
		 * the route does. Call it from that request's own handler, `await`s
		 * included: another request's context, or work taken out of the handler's
		 * async context, is refused. `forbidden` also: not a person, disabled, a
		 * request that arrived with a token, or one Pulso did not hand to the
		 * extension (a rebuilt or cloned one included).
		 */
		signIn(
			c: Context,
			userId: string,
			options?: { next?: string | null },
		): Promise<Response>;
		/**
		 * Replaces this activation's sign-in buttons (served by `/instance` and
		 * `ocicat.json`), checked like `ExtensionParts.loginMethods`: at most 50,
		 * unique ids of `^[a-z0-9-]{1,64}$`, labels of one line of 1 to 60
		 * characters with no control or format characters (zero-width and
		 * bidi ones: `\p{Cc}`, `\p{Cf}`), and plain paths of the extension's
		 * routes. A list that fails the check is
		 * refused whole (it rejects, also from `setup`, and the buttons stay as
		 * they were). From `start` on it applies (`applied: true`); from
		 * `setup`, or once this activation is no longer plugged in, it changes
		 * nothing (`applied: false`). No transaction and no event: the app asks
		 * for `/instance` when it loads, and `ocicat.json` may be cached for 60 s.
		 */
		setLoginMethods(
			methods: readonly LoginMethod[],
		): Promise<{ applied: boolean }>;
	};
	mcp: {
		/**
		 * Runs a tool now as whoever asked for it: what `beforeTool` held, with
		 * the `name`, `input` and `call.actor` it was given (they survive JSON).
		 * No `beforeTool` and no call limit. The rest is a direct call's, decided
		 * when it runs: the token must still work and be what `actor` says, and
		 * scope, workspace setting, permissions and arguments are checked again.
		 * It answers like the direct call, a refusal as `isError` (also while
		 * this activation is not plugged in, or once a shutdown is 5 s in). A
		 * shutdown waits for it before unplugging the extension. Never call it
		 * inside `runTx`.
		 */
		run(name: string, input: unknown, actor: Actor): Promise<ToolReply>;
	};
	brand: {
		/**
		 * Replaces this activation's brand with `parts`, checked like
		 * `ExtensionParts.brand`, except that a value that is not valid (a
		 * callback that is not a function included) is ignored, warned and
		 * listed in `ignored`, and that part stays as it was. Absent parts are
		 * Pulso's. One swap, inside a transaction: the brand core sees, what
		 * `/instance` says, the MCP name of new sessions (open ones keep theirs)
		 * and the CSS, asked again at once. After the commit, a `theme` event
		 * with the current theme version goes to every workspace, so open tabs
		 * ask for `/instance` again (the CSS is seen on reload). From `setup`, or
		 * once this activation is no longer plugged in, it changes nothing
		 * (`applied: false`): from `start` on it applies. Rejects at once inside
		 * a transaction, and when `parts` is not an object.
		 */
		set(
			parts: BrandParts,
		): Promise<{ applied: boolean; ignored: Array<keyof BrandParts> }>;
	};
	workspaces: {
		/**
		 * Pauses token writes in `workspaceId` while this extension is not the
		 * active one (`who`: tokens of agent members, or every token); `null`
		 * lifts it. Writes with the caller's `tx` and records `settings.changed`
		 * (`data.writePause`). Rejects once this activation is unplugged (and
		 * from `setup`, before it is plugged in). While this extension is active
		 * the pause stops nothing; when it is missing (deactivated, failed, not
		 * yet activated after a start) the tokens it reaches only read, until it
		 * comes back or an admin resumes them in Settings → Agents & MCP.
		 */
		guardTokenWrites(
			tx: Tx,
			actor: Actor,
			workspaceId: string,
			who: "agents" | "all" | null,
		): Promise<void>;
	};
}

/** A sign-in button of the extension (served by its routes). */
export type LoginMethod = {
	/** `^[a-z0-9-]{1,64}$`, unique in the list. */
	id: string;
	/**
	 * One line each, 1 to 60 characters, no control or format characters
	 * (zero-width and bidi ones). Other blank-looking characters (a filler,
	 * a blank of Braille, a pile of combining marks) are not refused.
	 */
	label: { es: string; en: string };
	/** Relative to `/api/v1/ext/<id>/`, with or without a first slash: plain segments, no query. */
	path: string;
};

/**
 * An MCP tool of the extension; its final name is `<id with _>_<name>`. Checked
 * and copied when the extension is activated. What `run` throws, a
 * `PulsoError` included, reaches the client as a generic error: answer an
 * expected refusal with `isError`, in `call.locale` (the token owner's
 * language). `call.actor` always carries a token: its `can(ext.*)` needs
 * `tokenActions`.
 */
export interface ExtensionTool {
	name: string;
	description: string;
	/** A `z.object` of `host.lib.z` that JSON Schema can say. */
	input: z.ZodObject;
	write: boolean;
	destructive?: boolean;
	run(input: unknown, call: Call): Promise<ToolReply>;
}

/**
 * Runs before every tool call that would run, Community's and the extension's
 * (after the call limit). `input` passed the tool's schema and is what
 * `host.mcp.run` takes back; `call` is a copy. Throwing, answering anything
 * else or still running 5 s into a deactivation or a shutdown stops the call
 * with an error. If it waits, the token is looked at again before the tool
 * runs: revoked or expired meanwhile, nothing runs.
 */
export type BeforeTool = (q: {
	name: string;
	input: unknown;
	write: boolean;
	call: Call;
}) => Promise<{ proceed: true } | { proceed: false; reply: ToolReply }>;

/**
 * How the extension changes the installation's brand, read once when it is
 * activated and again on each `host.brand.set` (the callbacks are called each
 * time). A value that is not valid is ignored with a warning; a callback that
 * is not a function fails the activation (in `host.brand.set` it is ignored
 * too). All of it stays in force while a shutdown drains; past the drain's
 * 5 s `css` and `mail` are not asked any more, like the routes.
 */
export interface BrandParts {
	/**
	 * `false` hides "Powered by Pulso" on the sign-in screens and "Sent with
	 * Pulso" under Pulso's mails (unless `mailFooter` gives its own line);
	 * `true` by default. `appName` alone hides neither.
	 */
	showPoweredBy?: boolean;
	/**
	 * What the app is called ("Pulso" by default): a name of one line, 60
	 * characters at most, with no control or format characters (zero-width
	 * and bidi ones), or "instance" for the installation's name (kept
	 * current as it is renamed). It reaches
	 * the interface (`{app}`, tab titles, history), the texts of Pulso's own
	 * mails, the errors a person reads, the OAuth error page, the MCP's
	 * instructions and texts, export file names and, until the installation is
	 * named, its default name. "Powered by Pulso" (`showPoweredBy`), "Sent with
	 * Pulso" (`mailFooter`), the CLI, logs, `PULSO_*` variables, headers, token
	 * prefixes and the package names keep "Pulso".
	 */
	appName?: "instance" | (string & {});
	/**
	 * The line under every mail in place of "Sent with Pulso", as text of
	 * 4,000 characters at most (`core.MAIL_FOOTER_MAX`); `null` = none.
	 * Synchronous and quick: nothing can cut it short. Throwing, or answering
	 * anything else, leaves Pulso's line (none with `showPoweredBy: false`).
	 */
	mailFooter?: BrandHooks["mailFooter"];
	/**
	 * A whole mail instead of Pulso's (`core.MAIL_TEMPLATES`, with the `vars`
	 * of `core.MailTemplateVars`); `null` = Pulso's. `vars` are plain text:
	 * `core.escapeHtml` them into HTML, which escapes `& < > "` but not `'`,
	 * so put them in text or in double-quoted attributes only. Never log them:
	 * they carry one-time links. Throwing, an answer that is not a mail or taking over
	 * 2 s (`core.BRAND_WAIT_MS`) leaves Pulso's mail, with a warning that says
	 * nothing of what was thrown. The subject is kept to one line. Never
	 * called inside a transaction.
	 */
	mail?: BrandHooks["mail"];
	/**
	 * Appended to the public `/theme.css`. Asked at most once a minute per
	 * activation or `host.brand.set` (`BRAND_CSS_TTL_MS`), and its answer, a
	 * failure included, served meanwhile: a failure, or over 2 s, serves the
	 * theme alone.
	 */
	css?: () => Promise<string>;
	/**
	 * The MCP server's name in new sessions, as `^[a-z0-9-]{1,32}$`; "ocicat"
	 * by default.
	 */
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
	 * None starts once unplugged; `dispose` waits 5 s at most for one in
	 * flight, then runs anyway.
	 */
	maintenance?: JobStep[];
	/**
	 * The extension's own loops: started once plugged in (it is already active
	 * for requests and watchers), stopped before unplugging. In a shutdown that
	 * is last: Pulso has taken nothing new for a while and nothing is in
	 * flight, so `stop` must not wait for a request to arrive. `stop` (like
	 * `dispose`) is let go after 5 s, with a warning.
	 */
	start?(): Promise<void>;
	stop?(): Promise<void>;
	/**
	 * Served under `/api/v1/ext/<id>/`, with paths relative to it, after Pulso's
	 * Origin check and session (or token): a write from another origin only
	 * gets to `publicPosts`. The session cookie, the OAuth state cookie and a
	 * Bearer are never handed on; the module's own cookies are. A body over
	 * 10 MB is cut (413). What they throw gets Pulso's error body (unless the
	 * app has its own `onError`) in the request's language: a `PulsoError`
	 * with `{ es, en }` says the side the request asks for, and a route that
	 * words its own answer reads the language with
	 * `host.shared.preferredLocale(c.req.header("accept-language"))`. A body
	 * that fails is cut without its message, and an unknown path is Pulso's
	 * 404. A response still streaming 5 s into a deactivation or a shutdown is
	 * cancelled (stop feeding it there), and a request not answered by then
	 * gets a 503.
	 */
	routes?: ExtRoutes;
	/**
	 * Of `routes`, the ones a token may call, as `["GET", "/items/:"]`: paths
	 * of plain segments, where `:` alone is any one segment. A rule that is
	 * anything else is ignored, with a warning. Without one, no token gets in.
	 */
	bearerRules?: Array<[method: string, path: string]>;
	/**
	 * POST paths of `routes` another site may post to (a SAML ACS, a
	 * `form_post`), as `/saml/acs`: plain segments, matched to the byte, no
	 * `:`. They skip the Origin check and always reach the module as nobody:
	 * `actor` is null and no cookie or `Authorization` is handed on, whatever
	 * was sent. Anything else in the list is ignored, with a warning.
	 */
	publicPosts?: string[];
	/**
	 * Sign-in buttons, public: their route signs in with `host.auth.signIn`.
	 * Checked like `host.auth.setLoginMethods` (a list that fails fails the
	 * activation), which replaces them while the extension runs.
	 */
	loginMethods?: LoginMethod[];
	/**
	 * The web chunk, served to signed-in sessions only at
	 * `/ext/<id>/<hash>/<path>` and cached for good: the hash follows the id
	 * and the version, so other files need another version. `asset` answers
	 * bytes and a media type of one line, or `null`: anything else is a 404
	 * that no cache keeps, with a warning.
	 */
	web?: {
		entry: string;
		asset(path: string): Promise<{ body: Uint8Array; type: string } | null>;
	};
	/** MCP tools, listed live in every session, and the pre-call hook. */
	tools?: ExtensionTool[];
	beforeTool?: BeforeTool;
	/** The installation's brand: white label. */
	brand?: BrandParts;
	/** Last call: release whatever `setup` took. Let go after 5 s, with a warning. */
	dispose?(): Promise<void>;
}

/** A module as the host receives it (already imported). */
export interface Extension {
	id: string;
	version: string;
	apiVersion: number;
	/**
	 * What exactly was loaded, when the host knows it: the loader of a signed
	 * module sets the sha256 (hex) of its manifest, which covers every file.
	 * The chunk's address follows it, so other bytes are another address even
	 * with the same version.
	 */
	build?: string;
	setup(host: HostApi): Promise<ExtensionParts>;
}

export type ExtensionStatus =
	| { state: "none" }
	| { state: "active"; id: string; version: string }
	| {
			state: "failed" | "incompatible";
			id: string;
			version: string;
			/** The English side of `text`, as the log writes it. */
			message: string;
			/** Why, for a person: the route and the license page pick a side. */
			text: Text;
	  };
