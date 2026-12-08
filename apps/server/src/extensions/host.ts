import { AsyncLocalStorage } from "node:async_hooks";
import * as core from "@cactusdeck/pulso-core";
import {
	type Actor,
	afterCommitIdle,
	allWorkspaceIds,
	announce,
	type Ctx,
	type ExtensionHooks,
	FILE_KEY,
	type FileStore,
	getInstanceAppearance,
	getInstanceTheme,
	logout,
	type Migration,
	migrateExtension,
	type Policy,
	runTx,
	setTokenWriteGuard,
	signInPerson,
} from "@cactusdeck/pulso-core";
import * as shared from "@cactusdeck/pulso-shared";
import {
	EXTENSION_ID,
	PulsoError,
	readableError,
	type Text,
	thrownMessage,
	thrownText,
} from "@cactusdeck/pulso-shared";
import * as orm from "drizzle-orm";
import * as pgCore from "drizzle-orm/pg-core";
import * as sqliteCore from "drizzle-orm/sqlite-core";
import { Hono } from "hono";
import type { Config } from "../config";
import { BootError } from "../db";
import { sanitizeNext } from "../http/routes/oauth";
import { sessionCookieName, setSessionCookie } from "../http/session";
import { IN_FLIGHT_WAIT_MS } from "../intake";
import type { JobStep } from "../jobs";
import { failure, pick, storedLocale } from "../mcp/format";
import { runHeldTool } from "../mcp/tools";
import {
	MCP_NAME,
	NOT_IN_A_NAME,
	type PlannedBrand,
	plannedBrand,
} from "./brand";
import {
	isPlainPath,
	methodPath,
	type PublishedExtension,
	publishedExtension,
	publishedMethods,
} from "./published";
import { invalidParts, type ModuleTool, plannedTools } from "./tools";
import {
	type BeforeTool,
	type BrandParts,
	type Extension,
	type ExtensionParts,
	type ExtensionStatus,
	HOST_API_VERSION,
	type HostApi,
	type LoginMethod,
} from "./types";

/** Who really made a request, out of the module's reach. */
export type Caller = {
	actor: Actor | null;
	/** It arrived with a token, accepted or not. */
	withToken: boolean;
};

/** One call into the active extension, from entering to leaving. */
export type ExtensionCall = {
	ext: Extension;
	parts: ExtensionParts;
	/** This activation's tools by final name, as checked when it was activated. */
	tools: ReadonlyMap<string, ModuleTool>;
	/** This activation's `beforeTool`. */
	beforeTool: BeforeTool | null;
	/** The paths after `/api/v1` another site may post to, of this activation. */
	publicPosts: readonly string[];
	/**
	 * Records who is behind `request`, the very object handed to the module,
	 * until the call leaves: all `host.auth.signIn` goes by.
	 */
	forwarded(request: Request, caller: Caller): void;
	/**
	 * Runs the module's `work` as this call, across its `await`s:
	 * `host.auth.signIn` takes a forwarded `Request` from nowhere else.
	 */
	running<T>(work: () => T): T;
	/**
	 * Runs `cut` if the 5 s bound passes with the call still in (at once if it
	 * has passed, also for a call that enters later): what would outlive
	 * `dispose`, or hold a shutdown, ends there.
	 */
	onAbandon(cut: () => void): void;
	/** Says the call is over; calling it again does nothing. */
	leave(): void;
};

/** The one place an extension plugs into (and out of) a running Pulso. */
export interface ExtensionHost {
	/**
	 * Sets `ext` up and plugs it in. With one already active, `ext` is set up
	 * and migrated while that one still runs; only then is the active one
	 * stopped and, in one transaction, swapped for `ext` (no request sees
	 * neither), `ext` started, and the old one disposed once its calls left.
	 * It is active from the swap on, so already while its `start` runs.
	 * `setup` and `start` get `ACTIVATION_WAIT_MS` each.
	 *
	 * Answers how the attempt ended. A failure before the swap leaves the
	 * active one as it was, never stopped; a `start` that fails after it
	 * brings the old one back (started again, never disposed), or leaves none
	 * if that start fails too. `status()` always says what is plugged in.
	 * Rejects with `HostClosingError` once `close()` ran, and at once when
	 * called inside a transaction.
	 */
	activate(ext: Extension): Promise<ExtensionStatus>;
	/**
	 * Unplugs the active extension, if any (a failed or incompatible status
	 * is cleared too, to `none`); its tables and data stay. Before
	 * `dispose` it waits for the calls and the module's maintenance step in
	 * flight (5 s at most for both, then responses still streaming are cut and
	 * a step still running is given up on: its sweep goes on) and for the
	 * after-commit work already queued (so never await it, or `activate`, from
	 * any of those: it would wait for itself). Rejects at once inside a
	 * transaction.
	 */
	deactivate(): Promise<void>;
	/**
	 * Shutdown's first step: from now on `activate` does nothing and rejects
	 * with `HostClosingError` (an activation already queued too); `deactivate`
	 * still works.
	 */
	close(): void;
	/** `close()` ran: no activation will be taken any more. */
	isClosing(): boolean;
	/**
	 * Shutdown's first step, synchronous: the 5 s of what is in flight start
	 * now, with the extension still plugged in, so that policy and hook decide
	 * to the end. At the bound calls are abandoned and steps given up on as in
	 * a deactivation. The `deactivate` that follows waits only for what is left
	 * of them, then, before it unplugs, for every `host.mcp.run` in flight and
	 * the after-commit work (with no bound: the 10 s exit is the last way out).
	 * Past the bound no `host.mcp.run` starts.
	 */
	drain(): void;
	/** `active` exactly while `active()` is not null. */
	status(): ExtensionStatus;
	/** The extension plugged in right now: from its swap in to its swap out. */
	active(): { ext: Extension; parts: ExtensionParts } | null;
	/**
	 * Enters the active extension for one call (a request, a file, a tool
	 * run): `null` once it is unplugged, else what is plugged in, which stays
	 * undisposed until `leave()` (5 s at most after it is unplugged). Always
	 * leave, in a `finally`.
	 */
	enter(): ExtensionCall | null;
	/**
	 * What a token may call of the active extension: its valid rules, as paths
	 * after `/api/v1`, all under `/ext/<id>/`.
	 */
	bearerRules(): ReadonlyArray<readonly [method: string, path: string]>;
	/**
	 * The active extension's valid `publicPosts`, as paths after `/api/v1`, all
	 * under `/ext/<id>/`.
	 */
	publicPosts(): readonly string[];
	/**
	 * The active extension's MCP tools as checked and copied when it was
	 * activated: the same list for as long as it is plugged in.
	 */
	tools(): readonly ModuleTool[];
	/**
	 * What `/instance` and `pulso.json` say of the active extension, copied
	 * from what was validated when it was activated (the brand and the
	 * sign-in buttons, when they last changed: `host.brand.set`,
	 * `host.auth.setLoginMethods`).
	 */
	published(): PublishedExtension;
	/** The MCP server's name: the active extension's valid `brand.mcpName`, else "pulso". */
	mcpName(): string;
	/** What the active extension appends to `/theme.css`: "" without any, or when it fails. Never rejects. */
	brandCss(): Promise<string>;
	/**
	 * The active extension's housekeeping steps, wrapped: they never throw, and
	 * one called after its extension left does nothing.
	 */
	maintenanceSteps(): JobStep[];
	/**
	 * Called right after each swap, outside its transaction, with `active()`
	 * and `status()` already changed: plugged in (before `start`), unplugged
	 * (before `dispose`: let go of its pieces here). A cache keyed on it is
	 * never stale. An activation that never got plugged in calls nothing.
	 * Returns the unsubscribe.
	 */
	onChange(fn: () => void): () => void;
}

export type HostLog = {
	info(message: string): void;
	warn(message: string): void;
	error(message: string): void;
};

export type ExtensionHostDeps = {
	/** The process's one ctx: handed to the extension as it is. */
	ctx: Ctx;
	config: Config;
	/**
	 * Runs once before the extension's pending migrations (none pending, no
	 * call): the server copies the SQLite file here. A failure stops the
	 * activation with nothing applied.
	 */
	beforeMigrating?: (ext: { id: string; version: string }) => Promise<void>;
	/**
	 * Called once the migrations `beforeMigrating` announced are over, applied
	 * or failed (the server's heartbeat stops saying "migrating").
	 */
	afterMigrating?: () => void;
	/** Where the host and the extension's `host.log` write; the console by default. */
	log?: HostLog;
};

/** A maintenance step while it runs. */
type RunningStep = {
	name: string;
	work: Promise<string>;
	/** Answers its sweep without it. */
	giveUp(): void;
};

/** What an activation plugged in, to take exactly that out again. */
type Plugged = {
	ext: Extension;
	parts: ExtensionParts;
	/** In the seams: set and cleared with them. */
	live: boolean;
	/** The maintenance steps running right now. */
	inFlight: Set<RunningStep>;
	/** The calls that entered and have not left. */
	calls: number;
	/** Its `host.mcp.run` calls in flight: a shutdown unplugs only after them. */
	runs: Set<Promise<unknown>>;
	/** Shutdown sealed it: no `host.mcp.run` starts any more. */
	sealed: boolean;
	/** Called when the last of them leaves. */
	lastLeft: (() => void) | null;
	bearerRules: Array<[method: string, path: string]>;
	publicPosts: string[];
	tools: readonly ModuleTool[];
	toolsByName: ReadonlyMap<string, ModuleTool>;
	beforeTool: BeforeTool | null;
	brand: PlannedBrand;
	/** Its sign-in buttons, checked and copied: `setup`'s, then `host.auth.setLoginMethods`'s. */
	methods: readonly LoginMethod[];
	/** Changed in its buttons and its brand only: the extension's own part is the activation's. */
	published: PublishedExtension;
	/** What to cut at the 5 s bound. */
	cuts: Set<() => void>;
	/** The bound passed. */
	abandoned: boolean;
	/** Delegates to the module's policy while `live`. */
	policy: Policy | null;
	listeners: Pick<ExtensionHooks, "taskEvents" | "adminEvents" | "afterCommit">;
	tokenActions: { read: string[]; write: string[] };
	steps: JobStep[];
};

/**
 * What `setup` and `start` get, each: a module that needs longer does it in
 * the background. Migrations do not count (they cannot be cut half-way).
 */
export const ACTIVATION_WAIT_MS = 15_000;

/** `activate` once the host is closed (a shutdown is under way): the server answers 503. */
export class HostClosingError extends Error {
	readonly text: Text = {
		es: "Pulso se está cerrando: no se activa ningún módulo.",
		en: "Pulso is shutting down: no module is turned on.",
	};

	constructor() {
		super("Pulso is shutting down: no module is turned on.");
		this.name = "HostClosingError";
	}
}

/** Why something thrown while a module was turned on or off, for a person. Never throws. */
export function reasonOf(thrown: unknown): Text {
	try {
		if (thrown instanceof HostClosingError || thrown instanceof BootError)
			return thrown.text;
	} catch {
		// A module's own, hostile to `instanceof`.
	}
	return thrownText(thrown);
}

/** What `setup` returned, or a step it did not finish: why the module does not take. */
const invalid = (text: Text) => new PulsoError("validation", text);

const NO_TOOLS: readonly ModuleTool[] = [];

const LISTENERS = ["taskEvents", "adminEvents", "afterCommit"] as const;

const TOKEN_METHODS = new Set([
	"GET",
	"HEAD",
	"POST",
	"PUT",
	"PATCH",
	"DELETE",
]);
/** Plain segments, or `:` alone for any one: nothing a regular expression reads otherwise, dots aside. */
const RULE_PATH = /^\/$|^(?:\/(?::|[A-Za-z0-9_~-][A-Za-z0-9._~-]*))+$/;

const forbidden = (message: Text) => new PulsoError("forbidden", message);

// What the module throws reaches Community's own catches, in requests and in
// background work alike (live delivery, cycles, imports, mail): there it
// leaves only as a `readableError`, which reads safely all the way down.

/** `listener`, throwing only what reads safely. */
const readableListener =
	<A>(listener: (a: A) => Promise<void>) =>
	async (a: A): Promise<void> => {
		try {
			await listener(a);
		} catch (e) {
			throw readableError(e);
		}
	};

/**
 * `policy` while `live()`, else straight to `next()`; what it throws reads
 * safely, and what the rest of the chain throws through `next()` comes out
 * untouched.
 */
function readablePolicy(policy: Policy, live: () => boolean): Policy {
	return async (q, next) => {
		if (!live()) return next();
		const fromNext = new Set<unknown>();
		try {
			return await policy(q, async () => {
				try {
					return await next();
				} catch (e) {
					fromNext.add(e);
					throw e;
				}
			});
		} catch (e) {
			if (fromNext.has(e)) throw e;
			throw readableError(e);
		}
	};
}

/** Where a sign-in goes: `next` as a header carries it, or `/` when none can. */
function locationOf(publicUrl: string, next: string): string {
	const url = `${publicUrl}${next}`;
	if (!/[\u0100-\uffff]/.test(url)) return url;
	try {
		return encodeURI(url);
	} catch {
		// A lone surrogate: no path at all.
		return `${publicUrl}/`;
	}
}

/** `list` without the very functions in `taken` (by identity). */
const without = <T>(list: readonly T[], taken: readonly T[]): T[] =>
	list.filter((item) => !taken.includes(item));

/** The most sign-in buttons an extension may show. */
const LOGIN_METHODS_MAX = 50;
const LOGIN_METHOD_ID = /^[a-z0-9-]{1,64}$/;
/** A button's label, in UTF-16 code units: as long as the app's name. */
const LOGIN_LABEL_MAX = 60;

const isLoginLabel = (value: unknown): value is string =>
	typeof value === "string" &&
	value.length <= LOGIN_LABEL_MAX &&
	value.trim() !== "" &&
	!NOT_IN_A_NAME.test(value);

/**
 * `value` as sign-in buttons, copied (id, both labels and path: nothing else),
 * or what is wrong with it. They go on the public sign-in screen of the whole
 * installation: short labels of one line, and paths that become links to the
 * extension's own routes. Each field is read once.
 */
function loginMethodsOf(value: unknown): LoginMethod[] | Text {
	if (!Array.isArray(value))
		return { es: "no es una lista", en: "it is not a list" };
	// Its length read once, and walked by index up to it: neither an iterator
	// of its own nor a length that changes makes it more than the 50.
	const count: number = value.length;
	if (count > LOGIN_METHODS_MAX)
		return {
			es: `hay más de ${LOGIN_METHODS_MAX} botones`,
			en: `there are more than ${LOGIN_METHODS_MAX} buttons`,
		};
	const methods: LoginMethod[] = [];
	const ids = new Set<string>();
	for (let i = 0; i < count; i++) {
		const m = value[i] as Record<string, unknown> | null;
		const id = m?.id;
		const path = m?.path;
		const label = m?.label as Record<string, unknown> | null | undefined;
		const es = label?.es;
		const en = label?.en;
		if (typeof id !== "string" || !LOGIN_METHOD_ID.test(id) || ids.has(id))
			return {
				es: "cada botón lleva un id sin repetir de minúsculas, cifras y guiones (hasta 64)",
				en: "each button needs a unique id of lowercase letters, digits and hyphens (up to 64)",
			};
		if (!isLoginLabel(es) || !isLoginLabel(en))
			return {
				es: `cada botón lleva label { es, en }, cada una de una línea de 1 a ${LOGIN_LABEL_MAX} caracteres, sin caracteres de control ni de formato (los de ancho cero y los bidi)`,
				en: `each button needs label { es, en }, each one a single line of 1 to ${LOGIN_LABEL_MAX} characters, without control or format characters (zero-width and bidi ones)`,
			};
		if (typeof path !== "string" || !isPlainPath(methodPath(path)))
			return {
				es: "cada botón lleva una ruta simple de las rutas del módulo",
				en: "each button needs a plain path of the module's routes",
			};
		ids.add(id);
		methods.push({ id, label: { es, en }, path });
	}
	return methods;
}

/** Throws when `parts` is not what `setup` must return (only the pieces the host plugs in here). */
function checkParts(parts: unknown, ctx: Ctx): asserts parts is ExtensionParts {
	/** `what` as a plain string is a name of the contract: the same in both. */
	const bad = (what: Text | string): never => {
		throw invalid(invalidParts(what));
	};
	if (typeof parts !== "object" || parts === null)
		bad({ es: "no es un objeto", en: "it is not an object" });
	const p = parts as Record<string, unknown>;
	const optionalFunction = (key: string) => {
		if (p[key] !== undefined && typeof p[key] !== "function")
			bad({
				es: `${key} no es una función`,
				en: `${key} is not a function`,
			});
	};
	for (const key of ["policy", "beforeTool", "start", "stop", "dispose"])
		optionalFunction(key);
	if (p.hooks !== undefined) {
		if (typeof p.hooks !== "object" || p.hooks === null) bad("hooks");
		const hooks = p.hooks as Record<string, unknown>;
		for (const key of LISTENERS) {
			const list = hooks[key];
			if (list === undefined) continue;
			if (!Array.isArray(list) || list.some((f) => typeof f !== "function"))
				bad({
					es: `hooks.${key} no es una lista de funciones`,
					en: `hooks.${key} is not a list of functions`,
				});
		}
	}
	if (p.tokenActions !== undefined) {
		const t = p.tokenActions as Record<string, unknown> | null;
		if (typeof t !== "object" || t === null) bad("tokenActions");
		for (const key of ["read", "write"]) {
			const list = (t as Record<string, unknown>)[key];
			if (
				list !== undefined &&
				(!Array.isArray(list) || list.some((a) => typeof a !== "string"))
			)
				bad(`tokenActions.${key}`);
		}
	}
	if (p.maintenance !== undefined) {
		if (
			!Array.isArray(p.maintenance) ||
			p.maintenance.some(
				(s) =>
					typeof s !== "object" ||
					s === null ||
					typeof (s as JobStep).name !== "string" ||
					typeof (s as JobStep).run !== "function",
			)
		)
			bad({
				es: "maintenance no es una lista de pasos { name, run }",
				en: "maintenance is not a list of { name, run } steps",
			});
	}
	if (p.routes !== undefined) {
		const app = p.routes as { fetch?: unknown; routes?: unknown } | null;
		if (typeof app?.fetch !== "function" || !Array.isArray(app.routes))
			bad({
				es: "routes no es una aplicación de Hono",
				en: "routes is not a Hono app",
			});
	}
	if (p.bearerRules !== undefined && !Array.isArray(p.bearerRules))
		bad({ es: "bearerRules no es una lista", en: "bearerRules is not a list" });
	if (p.publicPosts !== undefined && !Array.isArray(p.publicPosts))
		bad({ es: "publicPosts no es una lista", en: "publicPosts is not a list" });
	if (p.loginMethods !== undefined) {
		const methods = loginMethodsOf(p.loginMethods);
		if (!Array.isArray(methods))
			bad({
				es: `loginMethods: ${methods.es}`,
				en: `loginMethods: ${methods.en}`,
			});
	}
	if (p.brand !== undefined) {
		if (typeof p.brand !== "object" || p.brand === null)
			bad({ es: "brand no es un objeto", en: "brand is not an object" });
		const brand = p.brand as Record<string, unknown>;
		for (const key of ["css", "mail", "mailFooter"])
			if (brand[key] !== undefined && typeof brand[key] !== "function")
				bad({
					es: `brand.${key} no es una función`,
					en: `brand.${key} is not a function`,
				});
	}
	if (p.web !== undefined) {
		const web = p.web as { entry?: unknown; asset?: unknown } | null;
		if (
			typeof web?.entry !== "string" ||
			!isPlainPath(web.entry) ||
			typeof web.asset !== "function"
		)
			bad({
				es: "web no trae una entrada relativa y una función asset",
				en: "web does not have a relative entry and an asset function",
			});
	}
	if (p.migrations !== undefined) {
		const all = p.migrations as Record<string, unknown> | null;
		const list = all?.[ctx.dialect];
		if (
			!Array.isArray(list) ||
			list.some(
				(m: Migration) =>
					typeof m !== "object" ||
					m === null ||
					typeof m.tag !== "string" ||
					typeof m.sql !== "string",
			)
		)
			bad({
				es: `no trae migraciones para ${ctx.dialect}`,
				en: `it has no migrations for ${ctx.dialect}`,
			});
	}
}

/**
 * The extension host: at most one extension at a time, activated and
 * deactivated while Pulso runs. Activating sets the extension up with a
 * `HostApi`, applies its migrations, plugs its pieces into the seams (inside
 * `runTx`, so no transaction is in flight, and copy-on-write), tells who
 * watches and starts it; any failure on the way, the swap's own commit
 * included, takes out what was plugged in, disposes of it and leaves the
 * status `failed` with the message. Calls are serialized.
 */
export function createExtensionHost(deps: ExtensionHostDeps): ExtensionHost {
	const { ctx } = deps;
	const log: HostLog = deps.log ?? {
		info: (m) => console.log(`[pulso] ${m}`),
		warn: (m) => ctx.log.warn(m),
		error: (m) => console.error(`[pulso] ${m}`),
	};
	let current: Plugged | null = null;
	/**
	 * What is plugged in now, changed by `plug`/`unplug` inside the swap's
	 * transaction (`current` follows once it is over): the routes, tools,
	 * bearer rules, public posts, chunk, MCP name and CSS read it, so while a swap
	 * commits they are the old module's or the new one's, never none.
	 */
	let plugged: Plugged | null = null;
	let state: ExtensionStatus = { state: "none" };
	const watchers = new Set<() => void>();
	/** A shutdown's drain: when its 5 s end, and the timer that ends them. */
	let draining: { until: number; timer: NodeJS.Timeout } | null = null;
	const waitLeft = () =>
		draining ? Math.max(0, draining.until - Date.now()) : IN_FLIGHT_WAIT_MS;

	// One activation or deactivation at a time, in call order.
	let queue: Promise<unknown> = Promise.resolve();
	const serial = <T>(work: () => Promise<T>): Promise<T> => {
		const run = queue.then(work);
		queue = run.catch(() => undefined);
		return run;
	};

	const notify = () => {
		for (const fn of [...watchers]) {
			try {
				fn();
			} catch (e) {
				log.error(
					`un oyente del cambio de extensión falló: ${thrownMessage(e)}`,
				);
			}
		}
	};

	/** The extension's files: `ext/<id>/<UUID>` in the installation's store. */
	const filesOf = (id: string): FileStore => {
		const prefix = `ext/${id}/`;
		const full = (key: string) => {
			const k = `${prefix}${key}`;
			if (!FILE_KEY.test(k)) throw new Error("Invalid file key");
			return k;
		};
		return {
			put: async (key, data) => ctx.files.put(full(key), data),
			async putStream(key, body, opts) {
				let k: string;
				try {
					k = full(key);
				} catch (e) {
					await body.cancel().catch(() => {});
					throw e;
				}
				return ctx.files.putStream(k, body, opts);
			},
			get: async (key) => ctx.files.get(full(key)),
			stream: async (key) => ctx.files.stream(full(key)),
			delete: async (key) => ctx.files.delete(full(key)),
			async *list(p, opts) {
				for await (const f of ctx.files.list(`${prefix}${p}`, opts))
					yield { key: f.key.slice(prefix.length), modifiedAt: f.modifiedAt };
			},
		};
	};

	// Who is behind each Request handed to a module and in which call, for as
	// long as that lasts; and the call the running code is in, across `await`s.
	// Together they refuse a Request Pulso did not hand over, one that came with
	// a token, and one used from another call's async context. They cannot stop
	// the module itself from carrying work across calls: a callback queued by
	// one call and run inside another's context, or the Response of a signIn
	// handed to another call, still signs in (docs/extensiones.md says not to).
	const callers = new WeakMap<Request, Caller & { callId: object }>();
	const runningCall = new AsyncLocalStorage<object>();

	const signIn: HostApi["auth"]["signIn"] = async (c, userId, options) => {
		// Never `c.env`: the module may rewrite it, and nesting an app loses it.
		const caller = callers.get(c.req.raw);
		if (!caller)
			throw forbidden({
				es: "Pulso no reconoce esta petición: el inicio de sesión necesita la que recibió el módulo",
				en: "Pulso does not recognize this request: signing in needs the one the module received",
			});
		if (runningCall.getStore() !== caller.callId)
			throw forbidden({
				es: "Esta petición es de otra llamada: el inicio de sesión se hace desde la suya",
				en: "This request belongs to another call: sign in from its own",
			});
		// A token must not turn into a session, whoever it belongs to.
		if (caller.withToken)
			throw forbidden({
				es: "Un token no puede iniciar una sesión",
				en: "A token cannot start a session",
			});
		const location = locationOf(
			deps.config.publicUrl,
			sanitizeNext(options?.next ?? undefined),
		);
		const token = await signInPerson(ctx, userId, {
			userAgent: c.req.header("user-agent") ?? "",
		});
		// The cookie is about to be replaced: the session it pointed at must not outlive it.
		if (caller.actor) await logout(ctx, caller.actor);
		setSessionCookie(c, deps.config, token);
		return c.redirect(location, 302);
	};

	/** `own` gives the activation this copy of the API was handed to, once it has one. */
	const hostApi = (id: string, own: () => Plugged | null): HostApi => ({
		apiVersion: HOST_API_VERSION,
		pulsoVersion: ctx.version,
		dialect: ctx.dialect,
		publicUrl: deps.config.publicUrl,
		ctx,
		core,
		shared,
		lib: {
			z: shared.z,
			Hono,
			drizzle: { orm, sqlite: sqliteCore, pg: pgCore },
		},
		files: filesOf(id),
		auth: {
			sessionCookie: sessionCookieName(deps.config.publicUrl),
			signIn,
			setLoginMethods: async (methods) => setLoginMethods(id, own, methods),
		},
		mcp: {
			async run(name, input, actor) {
				const plan = own();
				// A shutdown past its bound: it would end after the policy is gone.
				if (plan && draining && (plan.sealed || waitLeft() === 0))
					return failure(
						pick(
							await storedLocale(ctx, actor),
							"Pulso se está cerrando: la herramienta no se ejecutó.",
							"Pulso is shutting down: the tool did not run.",
						),
					);
				// Not from `setup`, nor once this activation is out: its data may already be gone.
				const call = plan?.live && plan === plugged ? enter() : null;
				if (!plan || !call)
					return failure(
						pick(
							await storedLocale(ctx, actor),
							"La extensión no está activa: la herramienta no se ejecutó.",
							"The extension is not active: the tool did not run.",
						),
					);
				const { timeZone } = deps.config;
				const run = runHeldTool(
					{ ctx, timeZone, ext: call },
					name,
					input,
					actor,
				);
				plan.runs.add(run);
				try {
					return await run;
				} finally {
					plan.runs.delete(run);
					call.leave();
				}
			},
		},
		log: {
			info: (m) => log.info(`[ext:${id}] ${m}`),
			warn: (m) => log.warn(`[ext:${id}] ${m}`),
			error: (m) => log.error(`[ext:${id}] ${m}`),
		},
		brand: { set: (parts) => setBrand(id, own, parts) },
		workspaces: {
			async guardTokenWrites(tx, actor, workspaceId, who) {
				// Its own transaction, the one it was handed: a write outside the queue is refused.
				if (ctx.txScope && ctx.txScope.current() !== tx)
					throw new Error(
						"guardTokenWrites va dentro de runTx, con su transacción.",
					);
				if (who !== null && who !== "agents" && who !== "all")
					throw new PulsoError("validation", {
						es: "La pausa es para «agents», «all» o null.",
						en: "The pause is for “agents”, “all” or null.",
					});
				// Read in the caller's transaction: plugging in and out wait for it.
				const plan = own();
				if (!plan?.live || plan !== plugged)
					throw new PulsoError("conflict", {
						es: "La extensión no está activa: la pausa no se cambió.",
						en: "The extension is not active: the pause was not changed.",
					});
				await setTokenWriteGuard(
					ctx,
					tx,
					actor,
					workspaceId,
					who === null ? null : { extensionId: id, who },
				);
			},
		},
	});

	/**
	 * `host.brand.set` of the activation `own` gives: `parts` checked against
	 * the brand in force, then one swap in a transaction that finds it still
	 * plugged in, and a `theme` per workspace once that commits.
	 */
	const setBrand = async (
		id: string,
		own: () => Plugged | null,
		parts: unknown,
	): ReturnType<HostApi["brand"]["set"]> => {
		// Its transaction would wait for the one it is called from.
		if (ctx.txScope?.current() !== undefined)
			throw new Error(
				"No se puede cambiar la marca dentro de una transacción.",
			);
		const plan = own();
		const isIn = () => plan?.live === true && plan === plugged;
		if (!plan || !isIn()) return { applied: false, ignored: [] };
		if (typeof parts !== "object" || parts === null)
			throw new Error("La marca no es un objeto.");
		let next: ReturnType<typeof plannedBrand>;
		try {
			next = plannedBrand(parts as BrandParts, {
				enter: () => enterPlan(plan),
				warn: (m) => log.warn(`[ext:${id}] ${m}`),
				now: () => ctx.now(),
				kept: plan.brand.checked,
			});
		} catch (e) {
			throw readableError(e);
		}
		const { ignored, ...brand } = next;
		// What it replaced, once it did (set inside the transaction).
		let was = null as Pick<Plugged, "brand"> | null;
		try {
			await runTx(ctx, async (tx) => {
				// Swapped out while it was checked: the brand is another's now.
				if (!isIn()) return;
				const theme = await getInstanceTheme({ db: tx, log: ctx.log });
				const workspaceIds = await allWorkspaceIds(tx);
				// Read in the change, as in a swap: no rename slips in between.
				if (brand.hooks?.appNameIsInstallation)
					brand.hooks.appName = theme.name;
				was = { brand: plan.brand };
				plan.brand = brand;
				// The buttons stay: whatever `host.auth.setLoginMethods` last left.
				plan.published = { ...plan.published, branding: brand.branding };
				ctx.hooks.brand = brand.hooks;
				// The theme itself did not change: its version stays, and open tabs ask for /instance.
				const at = ctx.now();
				for (const workspaceId of workspaceIds)
					announce(tx, {
						type: "theme",
						workspaceId,
						version: theme.version,
						at,
					});
			});
		} catch (e) {
			// Undone at once, before the next transaction in the queue starts.
			if (was && plan.brand === brand) {
				const { brand: before } = was;
				plan.brand = before;
				// Only the brand goes back: buttons changed meanwhile stay.
				plan.published = { ...plan.published, branding: before.branding };
				if (ctx.hooks.brand === brand.hooks) ctx.hooks.brand = before.hooks;
			}
			throw e;
		}
		// Not applied (swapped out meanwhile): nothing of it was taken, so nothing was ignored either.
		return was ? { applied: true, ignored } : { applied: false, ignored: [] };
	};

	/**
	 * `host.auth.setLoginMethods` of the activation `own` gives: the list
	 * checked first (refused whole), then swapped in one synchronous step if
	 * that activation is still plugged in. Nothing else is stored: `/instance`
	 * and `pulso.json` read `published()` on every request.
	 */
	const setLoginMethods = async (
		id: string,
		own: () => Plugged | null,
		value: unknown,
	): ReturnType<HostApi["auth"]["setLoginMethods"]> => {
		const methods = loginMethodsOf(value);
		if (!Array.isArray(methods))
			throw new PulsoError("validation", {
				es: `Los botones de inicio de sesión no son válidos: ${methods.es}.`,
				en: `The sign-in buttons are not valid: ${methods.en}.`,
			});
		const plan = own();
		// Not from `setup`, nor once this activation is out: the buttons are another's.
		if (!plan?.live || plan !== plugged) return { applied: false };
		plan.methods = methods;
		plan.published = {
			...plan.published,
			methods: publishedMethods(id, methods),
		};
		return { applied: true };
	};

	/**
	 * What `parts` brings to the seams: token actions outside `ext.<id>.*`
	 * dropped, and one listed as both `read` and `write` kept as `write` only.
	 */
	const planOf = (ext: Extension, parts: ExtensionParts): Plugged => {
		const tag = `[ext:${ext.id}]`;
		const own = `ext.${ext.id}.`;
		const actions = (list: readonly string[] | undefined) =>
			(list ?? []).filter((a) => {
				if (a.startsWith(own)) return true;
				log.warn(
					`${tag} se ignora la acción de token «${a}»: no empieza por ${own}`,
				);
				return false;
			});
		const write = actions(parts.tokenActions?.write);
		const read = actions(parts.tokenActions?.read).filter((a) => {
			if (!write.includes(a)) return true;
			log.warn(
				`${tag} la acción de token «${a}» está en read y en write: cuenta solo como escritura`,
			);
			return false;
		});
		const bearerRules = (parts.bearerRules ?? []).flatMap(
			(rule): Plugged["bearerRules"] => {
				const [method, path] = Array.isArray(rule) ? rule : [];
				if (
					typeof method === "string" &&
					typeof path === "string" &&
					TOKEN_METHODS.has(method.toUpperCase()) &&
					RULE_PATH.test(path) &&
					// An absolute path of the API is meant for a route that is not the module's.
					!path.startsWith("/api/")
				)
					return [[method.toUpperCase(), `/ext/${ext.id}${path}`]];
				log.warn(
					`${tag} se ignora la regla de token «${String(method)} ${String(path)}»: solo valen un método y una ruta simple dentro de /api/v1/ext/${ext.id}/`,
				);
				return [];
			},
		);
		const publicPosts = (parts.publicPosts ?? []).flatMap((path): string[] => {
			if (
				typeof path === "string" &&
				path.startsWith("/") &&
				// No trailing slash, wildcard or escape: one spelling, matched to the byte.
				isPlainPath(path.slice(1)) &&
				!path.startsWith("/api/")
			)
				return [`/ext/${ext.id}${path}`];
			log.warn(
				`${tag} se ignora la ruta pública «${String(path)}»: solo vale una ruta literal dentro de /api/v1/ext/${ext.id}/`,
			);
			return [];
		});
		const tools = plannedTools(ext.id, parts.tools);
		const brand = plannedBrand(parts.brand, {
			enter: () => enterPlan(plan),
			warn: (m) => log.warn(`${tag} ${m}`),
			now: () => ctx.now(),
		});
		const { policy } = parts;
		// Checked by `checkParts` just before, in the same synchronous step.
		const methods = loginMethodsOf(parts.loginMethods ?? []);
		if (!Array.isArray(methods))
			throw invalid({
				es: `loginMethods no válidos: ${methods.es}`,
				en: `invalid loginMethods: ${methods.en}`,
			});
		const plan: Plugged = {
			ext,
			parts,
			live: false,
			inFlight: new Set(),
			calls: 0,
			runs: new Set(),
			sealed: false,
			lastLeft: null,
			bearerRules,
			publicPosts,
			tools: tools.length > 0 ? tools : NO_TOOLS,
			toolsByName: new Map(tools.map((tool) => [tool.name, tool])),
			beforeTool: parts.beforeTool?.bind(parts) ?? null,
			brand,
			methods,
			published: publishedExtension({
				ext,
				parts,
				methods,
				branding: brand.branding,
			}),
			cuts: new Set(),
			abandoned: false,
			// Whoever read the list while it was plugged in may still call it.
			policy: policy ? readablePolicy(policy, () => plan.live) : null,
			// Wrapped once: `unplug` takes these very functions out again.
			listeners: {
				taskEvents: (parts.hooks?.taskEvents ?? []).map(readableListener),
				adminEvents: (parts.hooks?.adminEvents ?? []).map(readableListener),
				afterCommit: (parts.hooks?.afterCommit ?? []).map(readableListener),
			},
			tokenActions: { read, write },
			steps: (parts.maintenance ?? []).map((step) => ({
				name: `${tag} ${step.name}`,
				run: async () => {
					// A sweep takes its steps once, at its start.
					if (!plan.live)
						return `${tag} ${step.name}: omitido (el módulo ya no está activo)`;
					const work = (async () => {
						try {
							return await step.run();
						} catch (e) {
							log.error(
								`${tag} falló el paso de mantenimiento «${step.name}»: ${thrownMessage(e)}`,
							);
							return `error: ${thrownMessage(e)}`;
						}
					})();
					let giveUp = () => {};
					// A step that never ends must not hold its sweep, which shutdown awaits.
					const givenUp = new Promise<string>((resolve) => {
						giveUp = () =>
							resolve(
								`${tag} ${step.name}: sin terminar (el módulo se desactivó)`,
							);
					});
					const running = { name: step.name, work, giveUp };
					plan.inFlight.add(running);
					try {
						return await Promise.race([work, givenUp]);
					} finally {
						plan.inFlight.delete(running);
					}
				},
			})),
		};
		return plan;
	};

	// Both run inside `runTx`: with the write queue held, no transaction sees
	// half a change. Arrays are replaced, never mutated. `active()` and the
	// status follow once that transaction is over, in one go with `notify`.
	// Harmless when repeated (a swap redone outside the queue).
	const plug = (p: Plugged) => {
		if (p.live) return;
		if (p.policy) ctx.policies = [...ctx.policies, p.policy];
		const { hooks } = ctx;
		const { taskEvents, adminEvents, afterCommit } = p.listeners;
		hooks.taskEvents = [...hooks.taskEvents, ...taskEvents];
		hooks.adminEvents = [...hooks.adminEvents, ...adminEvents];
		hooks.afterCommit = [...hooks.afterCommit, ...afterCommit];
		hooks.tokenActions = {
			read: new Set(p.tokenActions.read),
			write: new Set(p.tokenActions.write),
		};
		hooks.brand = p.brand.hooks;
		hooks.extensionId = p.ext.id;
		p.live = true;
		plugged = p;
	};
	// Harmless on what was never plugged in, and when repeated: what is not
	// plugged in touches nothing (the token actions and brand are another's).
	const unplug = (p: Plugged) => {
		if (!p.live) return;
		if (p.policy) ctx.policies = ctx.policies.filter((x) => x !== p.policy);
		const { hooks } = ctx;
		const { taskEvents, adminEvents, afterCommit } = p.listeners;
		hooks.taskEvents = without(hooks.taskEvents, taskEvents);
		hooks.adminEvents = without(hooks.adminEvents, adminEvents);
		hooks.afterCommit = without(hooks.afterCommit, afterCommit);
		hooks.tokenActions = { read: new Set(), write: new Set() };
		if (hooks.brand === p.brand.hooks) hooks.brand = null;
		p.live = false;
		if (plugged === p) {
			plugged = null;
			// A swap plugs the next one right after, in the same transaction.
			hooks.extensionId = null;
		}
	};
	const activeOf = (p: Plugged): ExtensionStatus => ({
		state: "active",
		id: p.ext.id,
		version: p.ext.version,
	});
	/**
	 * Takes `from` out and puts `to` in, in one transaction (either may be
	 * null): no request or transaction sees a state in between. Then
	 * `active()` and the status (`after`) follow, and the watchers are told.
	 * A commit that fails undoes it at once (this runs before the next
	 * transaction in the queue starts, like the swap itself) and throws; with
	 * `mustHappen` (taking a module out) it is done anyway, outside the queue,
	 * and logged.
	 */
	const swap = async (
		from: Plugged | null,
		to: Plugged | null,
		after: ExtensionStatus,
		mustHappen = false,
	) => {
		try {
			await runTx(ctx, async (tx) => {
				// Read in the swap, so no rename can slip between this and the plug.
				const brand = to?.brand.hooks;
				if (brand?.appNameIsInstallation)
					brand.appName = (
						await getInstanceAppearance({ db: tx, log: ctx.log })
					).name;
				if (from) unplug(from);
				if (to) plug(to);
			});
		} catch (e) {
			if (!mustHappen) {
				if (to) unplug(to);
				if (from) plug(from);
				throw e;
			}
			const who = (to ?? from)?.ext.id ?? "";
			log.error(
				`[ext:${who}] se cambia sin la cola de escritura: ${thrownMessage(e)}`,
			);
			if (from) unplug(from);
			if (to) plug(to);
		}
		current = to;
		state = after;
		notify();
	};
	/**
	 * After `p` was swapped out: waits until nothing of it runs. The calls and
	 * the steps in flight first (they may commit), then what committed for its
	 * listeners. At once, so that 5 s is all a deactivation gives them:
	 * shutdown has 10.
	 */
	const retire = async (p: Plugged) => {
		await Promise.all([callsDone(p), stepsDone(p)]);
		await afterCommitIdle(ctx);
	};
	const abandonCalls = (p: Plugged) => {
		if (p.calls > 0)
			log.warn(
				`[ext:${p.ext.id}] las llamadas en curso (${p.calls}) no terminaron en ${IN_FLIGHT_WAIT_MS / 1000} s; se sigue con la desactivación`,
			);
		p.abandoned = true;
		for (const cut of [...p.cuts]) cut();
	};
	const giveUpSteps = (p: Plugged) => {
		const left = [...p.inFlight];
		if (left.length === 0) return;
		const names = left.map((step) => `«${step.name}»`).join(", ");
		log.warn(
			`[ext:${p.ext.id}] los pasos de mantenimiento en curso (${names}) no terminaron en ${IN_FLIGHT_WAIT_MS / 1000} s; se sigue con la desactivación`,
		);
		for (const step of left) step.giveUp();
	};
	/** Resolves once every call that entered `p` left, or 5 s later with a warning. */
	const callsDone = (p: Plugged): Promise<void> => {
		if (p.calls === 0) return Promise.resolve();
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				p.lastLeft = null;
				abandonCalls(p);
				resolve();
			}, waitLeft());
			p.lastLeft = () => {
				clearTimeout(timer);
				resolve();
			};
		});
	};
	/** Resolves once the steps in flight of `p` ended, or 5 s later with a warning, giving up on them. */
	const stepsDone = (p: Plugged): Promise<void> => {
		if (p.inFlight.size === 0) return Promise.resolve();
		const steps = [...p.inFlight];
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				giveUpSteps(p);
				resolve();
			}, waitLeft());
			void Promise.all(steps.map((step) => step.work)).then(() => {
				clearTimeout(timer);
				resolve();
			});
		});
	};
	const enter = (): ExtensionCall | null => enterPlan(plugged);
	// A named activation, for the seams that core calls: they are reached from
	// the plug on, inside the swap's transaction, like everything that reads
	// `plugged`.
	const enterPlan = (p: Plugged | null): ExtensionCall | null => {
		// `live` goes first: a call that arrives while the unplugging commits stays out.
		if (!p?.live) return null;
		p.calls++;
		let left = false;
		// Its identity alone: what stays in an async context must not retain the call.
		const callId = {};
		const requests: Request[] = [];
		const cuts: Array<() => void> = [];
		return {
			ext: p.ext,
			parts: p.parts,
			tools: p.toolsByName,
			beforeTool: p.beforeTool,
			publicPosts: p.publicPosts,
			forwarded(request, caller) {
				if (left) return;
				requests.push(request);
				callers.set(request, { ...caller, callId });
			},
			running: (work) => runningCall.run(callId, work),
			onAbandon(cut) {
				if (left) return;
				if (p.abandoned) return cut();
				cuts.push(cut);
				p.cuts.add(cut);
			},
			leave() {
				if (left) return;
				left = true;
				for (const request of requests) callers.delete(request);
				for (const cut of cuts) p.cuts.delete(cut);
				p.calls--;
				if (p.calls === 0) p.lastLeft?.();
			},
		};
	};
	/**
	 * A shutdown, before unplugging: nothing is left that the policy or the
	 * hook would decide. The calls get what is left of the drain; `mcp.run`
	 * calls (which no bound can cut short) and the after-commit work in flight,
	 * which may start more of either, get whatever they need: the 10 s exit is
	 * the last way out. Then no `mcp.run` starts any more.
	 */
	const settle = async (p: Plugged) => {
		await callsDone(p);
		for (;;) {
			await Promise.allSettled([...p.runs]);
			// What the write queue holds commits first, and queues its listeners.
			await runTx(ctx, async () => {}).catch(() => {});
			await afterCommitIdle(ctx);
			if (p.runs.size === 0) break;
		}
		p.sealed = true;
	};

	/**
	 * `fn`, the module's `stop` or `dispose`: what it throws is logged, and one
	 * that has not ended in 5 s is let go with a warning. The activations wait
	 * in one queue, and a shutdown waits for it.
	 */
	const quietly = async (
		id: string,
		what: string,
		fn: (() => Promise<void>) | undefined,
	) => {
		if (!fn) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<"late">((resolve) => {
			timer = setTimeout(() => resolve("late"), IN_FLIGHT_WAIT_MS);
		});
		const work = (async () => fn())().then(
			() => "done" as const,
			(e: unknown) => {
				log.error(`[ext:${id}] falló ${what}: ${thrownMessage(e)}`);
				return "done" as const;
			},
		);
		try {
			if ((await Promise.race([work, late])) === "late")
				log.warn(
					`[ext:${id}] ${what} no terminó en ${IN_FLIGHT_WAIT_MS / 1000} s; se sigue sin esperarlo`,
				);
		} finally {
			clearTimeout(timer);
		}
	};

	/** Releases what `setup` took, if it returned anything that can. */
	const disposeOf = (id: string, parts: unknown) => {
		const p = parts as Partial<ExtensionParts> | null | undefined;
		return quietly(
			id,
			"dispose",
			typeof p?.dispose === "function" ? p.dispose.bind(p) : undefined,
		);
	};

	/**
	 * `run` (the module's `setup` or `start`), or a rejection once
	 * `ACTIVATION_WAIT_MS` pass; `late` then gets `run`, which may still end.
	 */
	const within = async <T>(
		what: "setup" | "start",
		run: Promise<T>,
		late?: (run: Promise<T>) => void,
	): Promise<T> => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const expired = new Promise<"expired">((resolve) => {
			timer = setTimeout(() => resolve("expired"), ACTIVATION_WAIT_MS);
		});
		const settled = run.then((value) => ({ value }));
		// A failure after the bound is nobody's: never an unhandled rejection.
		settled.catch(() => {});
		try {
			const first = await Promise.race([settled, expired]);
			if (first !== "expired") return first.value;
		} finally {
			clearTimeout(timer);
		}
		late?.(run);
		throw invalid({
			es: `La extensión no terminó ${what} en ${ACTIVATION_WAIT_MS / 1000} s.`,
			en: `The extension did not finish ${what} within ${ACTIVATION_WAIT_MS / 1000} s.`,
		});
	};

	/** The module's `start`, bounded; nothing to start is done at once. */
	const startOf = (p: Plugged) =>
		within(
			"start",
			(async () => {
				await p.parts.start?.();
			})(),
		);

	async function deactivateNow(): Promise<void> {
		const p = current;
		// Nothing plugged in: a failure it reported is cleared.
		if (!p) {
			state = { state: "none" };
			return;
		}
		const { id } = p.ext;
		await quietly(id, "stop", p.parts.stop?.bind(p.parts));
		if (draining) await settle(p);
		await swap(p, null, { state: "none" }, true);
		await retire(p);
		await quietly(id, "dispose", p.parts.dispose?.bind(p.parts));
		log.info(`[ext:${id}] desactivada`);
	}

	/**
	 * After the swap to `next` (or its commit failing, `swapped` false): `next`
	 * did not take. The one it replaced comes back (one swap, its `start`
	 * again) and `next` is disposed once its calls left; without one, or when
	 * its `start` fails too, nothing is active and the status is `failed`.
	 * Answers the attempt.
	 */
	async function fallBack(
		prev: Plugged | null,
		next: Plugged,
		error: unknown,
		swapped: boolean,
	): Promise<ExtensionStatus> {
		const { id, version } = next.ext;
		const why = reasonOf(error);
		const attempt: ExtensionStatus = {
			state: "failed",
			id,
			version,
			message: why.en,
			text: why,
		};
		log.error(`[ext:${id}] no se activó: ${attempt.message}`);
		if (swapped) await swap(next, prev, prev ? activeOf(prev) : attempt, true);
		else if (!prev) state = attempt;
		if (prev) {
			try {
				await startOf(prev);
				log.info(`[ext:${prev.ext.id}] sigue activa (${prev.ext.version})`);
			} catch (e) {
				const text = reasonOf(e);
				const message = text.en;
				log.error(`[ext:${prev.ext.id}] no volvió a arrancar: ${message}`);
				const { id: oldId, version: oldVersion } = prev.ext;
				await swap(
					prev,
					null,
					{ state: "failed", id: oldId, version: oldVersion, message, text },
					true,
				);
				await retire(prev);
				await disposeOf(oldId, prev.parts);
			}
		}
		await retire(next);
		await disposeOf(id, next.parts);
		return attempt;
	}

	async function activateNow(ext: Extension): Promise<ExtensionStatus> {
		if (closed) throw new HostClosingError();
		const prev = current;
		const shape = (ext ?? {}) as Partial<Record<keyof Extension, unknown>>;
		const id = typeof shape.id === "string" ? shape.id : "";
		const version = typeof shape.version === "string" ? shape.version : "";
		// With one active, it stays: the attempt only answers how it went.
		const fail = (
			text: Text,
			kind: "failed" | "incompatible" = "failed",
		): ExtensionStatus => {
			const message = text.en;
			const attempt: ExtensionStatus = {
				state: kind,
				id,
				version,
				message,
				text,
			};
			if (!prev) state = attempt;
			log.error(`[ext:${id}] no se activó: ${message}`);
			return attempt;
		};
		if (
			typeof shape.id !== "string" ||
			typeof shape.version !== "string" ||
			typeof shape.setup !== "function"
		)
			return fail({
				es: "No es una extensión: le falta id, version o setup.",
				en: "Not an extension: id, version or setup is missing.",
			});
		if (!EXTENSION_ID.test(id))
			return fail({
				es: `Id de extensión no válido: «${id}» (minúsculas y cifras, sin guiones; de 2 a 31 caracteres, empezando por una letra).`,
				en: `Invalid extension id: “${id}” (lowercase letters and digits, no hyphens; 2 to 31 characters, starting with a letter).`,
			});
		if (shape.apiVersion !== HOST_API_VERSION)
			return fail(
				{
					es: `La extensión usa la versión ${String(shape.apiVersion)} del contrato y esta versión de Pulso ofrece la ${HOST_API_VERSION}.`,
					en: `The extension uses version ${String(shape.apiVersion)} of the contract and this version of Pulso offers ${HOST_API_VERSION}.`,
				},
				"incompatible",
			);

		// 1. Prepared with the active one (if any) still plugged in and running.
		let parts: ExtensionParts;
		let own: Plugged | null = null;
		try {
			parts = await within(
				"setup",
				(async () => ext.setup(hostApi(id, () => own)))(),
				// Too late: its pieces are released and never plugged in.
				(late) =>
					void late.then(
						(p) => disposeOf(id, p),
						() => {},
					),
			);
		} catch (e) {
			return fail(reasonOf(e));
		}
		let plan: Plugged;
		try {
			checkParts(parts, ctx);
			plan = planOf(ext, parts);
			own = plan;
			const before = deps.beforeMigrating;
			let migrating = false;
			try {
				// Also without migrations: data of a newer version refuses this one.
				await migrateExtension(ctx, id, parts.migrations?.[ctx.dialect] ?? [], {
					beforeApplying: async () => {
						migrating = true;
						await before?.({ id, version });
					},
				});
			} finally {
				if (migrating) deps.afterMigrating?.();
			}
		} catch (e) {
			await disposeOf(id, parts);
			return fail(reasonOf(e));
		}

		// 2. The switch: the old one stops, one swap, the new one starts.
		if (prev)
			await quietly(prev.ext.id, "stop", prev.parts.stop?.bind(prev.parts));
		try {
			await swap(prev, plan, activeOf(plan));
		} catch (e) {
			return fallBack(prev, plan, e, false);
		}
		try {
			await startOf(plan);
		} catch (e) {
			return fallBack(prev, plan, e, true);
		}
		if (prev) {
			await retire(prev);
			await disposeOf(prev.ext.id, prev.parts);
			log.info(`[ext:${prev.ext.id}] reemplazada`);
		}
		log.info(`[ext:${id}] activa (${version})`);
		return activeOf(plan);
	}

	/** Throws when called with a transaction open in this async context. */
	const outsideTx = () => {
		if (ctx.txScope?.current() !== undefined)
			throw new Error(
				"No se puede activar ni desactivar una extensión dentro de una transacción.",
			);
	};
	let closed = false;

	return {
		activate: async (ext) => {
			outsideTx();
			if (closed) throw new HostClosingError();
			return serial(() => activateNow(ext));
		},
		deactivate: async () => {
			outsideTx();
			return serial(async () => {
				await deactivateNow();
				clearTimeout(draining?.timer);
				draining = null;
			});
		},
		close() {
			closed = true;
		},
		isClosing: () => closed,
		drain() {
			if (draining) return;
			const timer = setTimeout(() => {
				if (!current) return;
				abandonCalls(current);
				giveUpSteps(current);
			}, IN_FLIGHT_WAIT_MS);
			draining = { until: Date.now() + IN_FLIGHT_WAIT_MS, timer };
		},
		status: () => state,
		active: () => (current ? { ext: current.ext, parts: current.parts } : null),
		enter,
		bearerRules: () => plugged?.bearerRules ?? [],
		publicPosts: () => plugged?.publicPosts ?? [],
		tools: () => plugged?.tools ?? NO_TOOLS,
		published: () => plugged?.published ?? publishedExtension(null),
		mcpName: () => plugged?.brand.mcpName ?? MCP_NAME,
		brandCss: async () => (plugged ? plugged.brand.css() : ""),
		maintenanceSteps: () => current?.steps ?? [],
		onChange(fn) {
			watchers.add(fn);
			return () => {
				watchers.delete(fn);
			};
		},
	};
}
