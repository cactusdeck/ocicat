import * as core from "@cactusdeck/pulso-core";
import {
	afterCommitIdle,
	type Ctx,
	type ExtensionHooks,
	FILE_KEY,
	type FileStore,
	type Migration,
	migrateExtension,
	type Policy,
	runTx,
} from "@cactusdeck/pulso-core";
import * as shared from "@cactusdeck/pulso-shared";
import { EXTENSION_ID } from "@cactusdeck/pulso-shared";
import * as orm from "drizzle-orm";
import * as pgCore from "drizzle-orm/pg-core";
import * as sqliteCore from "drizzle-orm/sqlite-core";
import { Hono } from "hono";
import type { Config } from "../config";
import type { JobStep } from "../jobs";
import {
	type Extension,
	type ExtensionParts,
	type ExtensionStatus,
	HOST_API_VERSION,
	type HostApi,
} from "./types";

/** The one place an extension plugs into (and out of) a running Pulso. */
export interface ExtensionHost {
	/**
	 * Sets `ext` up and plugs it in; the active one, if any, is deactivated
	 * first. It is active from the swap on, so already while its `start` runs.
	 */
	activate(ext: Extension): Promise<ExtensionStatus>;
	/**
	 * Unplugs the active extension, if any; its tables and data stay. Before
	 * `dispose` it waits for the module's maintenance step in flight and for
	 * the after-commit work already queued (so never await it, or `activate`,
	 * from either of those: it would wait for itself).
	 */
	deactivate(): Promise<void>;
	/** `active` exactly while `active()` is not null. */
	status(): ExtensionStatus;
	/** The extension plugged in right now: from its swap in to its swap out. */
	active(): { ext: Extension; parts: ExtensionParts } | null;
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
	/** Where the host and the extension's `host.log` write; the console by default. */
	log?: HostLog;
};

/** What an activation plugged in, to take exactly that out again. */
type Plugged = {
	ext: Extension;
	parts: ExtensionParts;
	/** In the seams: set and cleared with them. */
	live: boolean;
	/** The maintenance steps running right now. */
	inFlight: Set<Promise<string>>;
	/** Delegates to the module's policy while `live`. */
	policy: Policy | null;
	listeners: Pick<ExtensionHooks, "taskEvents" | "adminEvents" | "afterCommit">;
	tokenActions: { read: string[]; write: string[] };
	steps: JobStep[];
};

const LISTENERS = ["taskEvents", "adminEvents", "afterCommit"] as const;

const messageOf = (e: unknown): string =>
	e instanceof Error ? e.message : String(e);

/** `list` without the very functions in `taken` (by identity). */
const without = <T>(list: readonly T[], taken: readonly T[]): T[] =>
	list.filter((item) => !taken.includes(item));

/** Throws when `parts` is not what `setup` must return (only the pieces the host plugs in here). */
function checkParts(parts: unknown, ctx: Ctx): asserts parts is ExtensionParts {
	const bad = (what: string): never => {
		throw new Error(`La extensión devolvió piezas no válidas: ${what}.`);
	};
	if (typeof parts !== "object" || parts === null) bad("no es un objeto");
	const p = parts as Record<string, unknown>;
	const optionalFunction = (key: string) => {
		if (p[key] !== undefined && typeof p[key] !== "function")
			bad(`${key} no es una función`);
	};
	for (const key of ["policy", "start", "stop", "dispose"])
		optionalFunction(key);
	if (p.hooks !== undefined) {
		if (typeof p.hooks !== "object" || p.hooks === null) bad("hooks");
		const hooks = p.hooks as Record<string, unknown>;
		for (const key of LISTENERS) {
			const list = hooks[key];
			if (list === undefined) continue;
			if (!Array.isArray(list) || list.some((f) => typeof f !== "function"))
				bad(`hooks.${key} no es una lista de funciones`);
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
			bad("maintenance no es una lista de pasos { name, run }");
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
			bad(`no trae migraciones para ${ctx.dialect}`);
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
	let state: ExtensionStatus = { state: "none" };
	const watchers = new Set<() => void>();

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
				log.error(`un oyente del cambio de extensión falló: ${messageOf(e)}`);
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

	const hostApi = (id: string): HostApi => ({
		apiVersion: HOST_API_VERSION,
		pulsoVersion: ctx.version,
		dialect: ctx.dialect,
		ctx,
		core,
		shared,
		lib: {
			z: shared.z,
			Hono,
			drizzle: { orm, sqlite: sqliteCore, pg: pgCore },
		},
		files: filesOf(id),
		log: {
			info: (m) => log.info(`[ext:${id}] ${m}`),
			warn: (m) => log.warn(`[ext:${id}] ${m}`),
			error: (m) => log.error(`[ext:${id}] ${m}`),
		},
	});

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
		const { policy } = parts;
		const plan: Plugged = {
			ext,
			parts,
			live: false,
			inFlight: new Set(),
			// Whoever read the list while it was plugged in may still call it.
			policy: policy
				? (q, next) => (plan.live ? policy(q, next) : next())
				: null,
			listeners: {
				taskEvents: [...(parts.hooks?.taskEvents ?? [])],
				adminEvents: [...(parts.hooks?.adminEvents ?? [])],
				afterCommit: [...(parts.hooks?.afterCommit ?? [])],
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
								`${tag} falló el paso de mantenimiento «${step.name}»: ${messageOf(e)}`,
							);
							return `error: ${messageOf(e)}`;
						}
					})();
					plan.inFlight.add(work);
					try {
						return await work;
					} finally {
						plan.inFlight.delete(work);
					}
				},
			})),
		};
		return plan;
	};

	// Both run inside `runTx`: with the write queue held, no transaction sees
	// half a change. Arrays are replaced, never mutated. `active()` and the
	// status follow once that transaction is over, in one go with `notify`.
	const plug = (p: Plugged) => {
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
		p.live = true;
	};
	// Harmless on what was never plugged in, and when repeated.
	const unplug = (p: Plugged) => {
		if (p.policy) ctx.policies = ctx.policies.filter((x) => x !== p.policy);
		const { hooks } = ctx;
		const { taskEvents, adminEvents, afterCommit } = p.listeners;
		hooks.taskEvents = without(hooks.taskEvents, taskEvents);
		hooks.adminEvents = without(hooks.adminEvents, adminEvents);
		hooks.afterCommit = without(hooks.afterCommit, afterCommit);
		hooks.tokenActions = { read: new Set(), write: new Set() };
		p.live = false;
	};
	const swapIn = async (p: Plugged) => {
		// A commit that fails takes it out again at once: this runs before the
		// next transaction in the queue starts, like the swap itself.
		await runTx(ctx, async () => plug(p)).catch((e: unknown) => {
			unplug(p);
			throw e;
		});
		current = p;
		state = { state: "active", id: p.ext.id, version: p.ext.version };
		notify();
	};
	/**
	 * Takes `p` out, whatever became of its swap in, says so when it was
	 * active (`after` is then the status) and waits until nothing of it runs.
	 */
	const swapOut = async (p: Plugged, after: ExtensionStatus) => {
		await runTx(ctx, async () => unplug(p)).catch((e: unknown) => {
			log.error(
				`[ext:${p.ext.id}] se desenchufa sin la cola de escritura: ${messageOf(e)}`,
			);
			unplug(p);
		});
		if (current === p) {
			current = null;
			state = after;
			notify();
		}
		// Before `dispose` takes away what they use: the steps in flight first
		// (they may commit), then what committed for its listeners.
		await Promise.all(p.inFlight);
		await afterCommitIdle(ctx);
	};

	const quietly = async (
		id: string,
		what: string,
		fn: (() => Promise<void>) | undefined,
	) => {
		if (!fn) return;
		try {
			await fn();
		} catch (e) {
			log.error(`[ext:${id}] falló ${what}: ${messageOf(e)}`);
		}
	};

	async function deactivateNow(): Promise<void> {
		const p = current;
		if (!p) return;
		const { id } = p.ext;
		await quietly(id, "stop", p.parts.stop?.bind(p.parts));
		await swapOut(p, { state: "none" });
		await quietly(id, "dispose", p.parts.dispose?.bind(p.parts));
		log.info(`[ext:${id}] desactivada`);
	}

	async function activateNow(ext: Extension): Promise<ExtensionStatus> {
		await deactivateNow();
		const shape = (ext ?? {}) as Partial<Record<keyof Extension, unknown>>;
		const id = typeof shape.id === "string" ? shape.id : "";
		const version = typeof shape.version === "string" ? shape.version : "";
		const fail = (
			message: string,
			kind: "failed" | "incompatible" = "failed",
		): ExtensionStatus => {
			state = { state: kind, id, version, message };
			log.error(`[ext:${id}] no se activó: ${message}`);
			return state;
		};
		if (
			typeof shape.id !== "string" ||
			typeof shape.version !== "string" ||
			typeof shape.setup !== "function"
		)
			return fail("No es una extensión: le falta id, version o setup.");
		if (!EXTENSION_ID.test(id))
			return fail(
				`Id de extensión no válido: «${id}» (minúsculas, cifras y guiones; de 2 a 31 caracteres, empezando por una letra).`,
			);
		if (shape.apiVersion !== HOST_API_VERSION)
			return fail(
				`La extensión usa la versión ${String(shape.apiVersion)} del contrato y esta versión de Pulso ofrece la ${HOST_API_VERSION}.`,
				"incompatible",
			);

		let parts: ExtensionParts;
		try {
			parts = await ext.setup(hostApi(id));
		} catch (e) {
			return fail(messageOf(e));
		}
		try {
			checkParts(parts, ctx);
			const plan = planOf(ext, parts);
			const before = deps.beforeMigrating;
			// Also without migrations: data of a newer version refuses this one.
			await migrateExtension(
				ctx,
				id,
				parts.migrations?.[ctx.dialect] ?? [],
				before ? { beforeApplying: () => before({ id, version }) } : {},
			);
			try {
				await swapIn(plan);
				await parts.start?.();
			} catch (e) {
				// Also when the swap's commit failed: its callback had plugged it in.
				await swapOut(plan, {
					state: "failed",
					id,
					version,
					message: messageOf(e),
				});
				throw e;
			}
		} catch (e) {
			const message = messageOf(e);
			const p = parts as Partial<ExtensionParts> | null;
			await quietly(
				id,
				"dispose",
				typeof p?.dispose === "function" ? p.dispose.bind(p) : undefined,
			);
			return fail(message);
		}
		log.info(`[ext:${id}] activa (${version})`);
		return state;
	}

	return {
		activate: (ext) => serial(() => activateNow(ext)),
		deactivate: () => serial(deactivateNow),
		status: () => state,
		active: () => (current ? { ext: current.ext, parts: current.parts } : null),
		maintenanceSteps: () => current?.steps ?? [],
		onChange(fn) {
			watchers.add(fn);
			return () => {
				watchers.delete(fn);
			};
		},
	};
}
