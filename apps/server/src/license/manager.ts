import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
	type Actor,
	assertCan,
	type Ctx,
	clearLicenseKey,
	encryptLegacyLicenseKey,
	readLicenseKey,
	recordModuleChange,
	saveLicenseKey,
} from "@cactusdeck/pulso-core";
import {
	DEFAULT_LOCALE,
	type License,
	type LicenseStatus,
	type Locale,
	type ModuleManifest,
	PulsoError,
	type Text,
	textIn,
	thrownMessage,
} from "@cactusdeck/pulso-shared";
import type { Config } from "../config";
import { todayIn } from "../cycleJobs";
import {
	type ExtensionHost,
	HostClosingError,
	reasonOf,
} from "../extensions/host";
import type { Extension } from "../extensions/types";
import type { Problem, TrustedKeys } from "./keys";
import { verifyLicense } from "./licenseKey";
import { detailOf, detailsOf, loadModule } from "./loader";
import { eligibility, verifyModule } from "./moduleFile";

export type { LicenseStatus };

/** The module's file in the data directory, beside `secret.key` (also with S3). */
export const MODULE_DIR = "extensions";
export const MODULE_FILE = "module.pulsomod";
const TEMP_FILE = /^\.module-[0-9a-f-]+\.tmp$/;

/** What the server says of each problem (the web words them in each language). */
export const PROBLEM_MESSAGES: Readonly<Record<Problem, Text>> = {
	no_trusted_keys: {
		es: "Esta compilación todavía no acepta licencias.",
		en: "This build does not accept licenses yet.",
	},
	malformed: {
		es: "El archivo o la clave no tiene el formato esperado.",
		en: "The file or key is not in the expected format.",
	},
	too_large: {
		es: "El archivo supera el máximo de 10 MB.",
		en: "The file is over the 10 MB limit.",
	},
	unknown_key: {
		es: "Está firmado con una clave que esta versión de Pulso no conoce.",
		en: "It is signed with a key this version of Pulso does not know.",
	},
	bad_signature: {
		es: "La firma no es válida: el archivo o la clave fue modificado.",
		en: "The signature is not valid: the file or key was changed.",
	},
	bad_files: {
		es: "Los archivos del módulo no coinciden con su manifiesto.",
		en: "The module's files do not match its manifest.",
	},
	other_version: {
		es: "Este módulo es para otra versión de Pulso.",
		en: "This module is for another version of Pulso.",
	},
	other_api: {
		es: "Este módulo usa otra versión del contrato de módulos de Pulso.",
		en: "This module uses another version of Pulso's module contract.",
	},
	no_license: {
		es: "Falta una clave de licencia válida para activar el módulo.",
		en: "A valid license key is needed to turn the module on.",
	},
	after_updates: {
		es: "Este módulo salió después de tu periodo de actualizaciones. Usa el módulo anterior o renueva.",
		en: "This module came out after your updates period. Use the previous module or renew.",
	},
	load_failed: {
		es: "El módulo no se pudo cargar ni activar.",
		en: "The module could not be loaded or turned on.",
	},
};

/** Saved only inactive, and only with no module active (C13). */
const KEPT_INACTIVE = new Set<Problem>(["no_license", "after_updates"]);

export interface LicenseManager {
	/** Loads the saved module, if it may run, before the server listens. Never throws. */
	boot(): Promise<void>;
	/** `locale`: the language of the module's `detail` (here and below; English without one). */
	status(locale?: Locale): Promise<LicenseStatus>;
	/** Verifies, saves and re-evaluates the module (422 with `details.problem` when not valid). */
	setKey(actor: Actor, text: string, locale?: Locale): Promise<LicenseStatus>;
	/** Removes the key: the module goes inactive, its data stays. */
	removeKey(actor: Actor, locale?: Locale): Promise<LicenseStatus>;
	/**
	 * Verifies, loads and activates a module file, then keeps it (422 with
	 * `details.problem` when refused: nothing changes). Rejects with
	 * `HostClosingError` during a shutdown.
	 */
	installModule(
		actor: Actor,
		bytes: Uint8Array,
		locale?: Locale,
	): Promise<LicenseStatus>;
	/** Deactivates the module and deletes its file; its data stays. */
	removeModule(actor: Actor, locale?: Locale): Promise<LicenseStatus>;
}

export type LicenseManagerDeps = {
	ctx: Ctx;
	config: Pick<Config, "dataDir" | "timeZone" | "extensionDisabled">;
	host: ExtensionHost;
	keys: TrustedKeys;
	/** Where boot problems go (one line each); the console by default. */
	warn?: (line: string) => void;
	/** Moves the temporary file into place (tests inject failures); `fs.rename` by default. */
	rename?: (from: string, to: string) => Promise<void>;
};

/** The module on disk, as read and checked. */
type Installed =
	| {
			verified: true;
			manifest: ModuleManifest;
			build: string;
			/** Imported once per file: the same object for every activation. */
			ext: Extension | null;
			/** Why it is not active, as last decided (null: it should be). */
			problem: Problem | null;
			detail: Text | null;
	  }
	| { verified: false; problem: Problem; detail: null };

const instance = { type: "instance" } as const;

/** A refusal the route answers 422, with the problem and its text. */
function refusal(problem: Problem, details: Record<string, unknown> = {}) {
	return new PulsoError("validation", PROBLEM_MESSAGES[problem], {
		problem,
		...details,
	});
}

/** `<major>.<minor>` of the running Pulso. */
const minorOf = (version: string): string =>
	/^(\d+\.\d+)\./.exec(version)?.[1] ?? version;

/**
 * The license key and the signed module of the installation. One thing at a
 * time (a lock of its own, never taken inside a transaction): boot, keys and
 * module files are serialized; an upload's body is read before. The key is
 * in the installation's settings, the module in
 * `<data>/extensions/module.pulsomod` (0600), written to a temporary file,
 * activated, then renamed into place.
 */
export function createLicenseManager(deps: LicenseManagerDeps): LicenseManager {
	const { ctx, config, host, keys } = deps;
	const warn = deps.warn ?? ((line) => console.warn(`[pulso] ${line}`));
	const move = deps.rename ?? rename;
	const dir = join(config.dataDir, MODULE_DIR);
	const file = join(dir, MODULE_FILE);
	let installed: Installed | null = null;

	let queue: Promise<unknown> = Promise.resolve();
	const locked = <T>(work: () => Promise<T>): Promise<T> => {
		const run = queue.then(work);
		queue = run.catch(() => undefined);
		return run;
	};

	/** Verifies, never throws: a malformed trusted entry is this build's fault, as if it trusted none. */
	const checkLicense = (text: string) => {
		try {
			return verifyLicense(text, keys);
		} catch (e) {
			warn(
				`las claves de confianza de licencias no son válidas: ${thrownMessage(e)}`,
			);
			return { ok: false, problem: "no_trusted_keys" } as const;
		}
	};
	const checkModule = (bytes: Uint8Array) => {
		try {
			return verifyModule(bytes, keys);
		} catch (e) {
			warn(
				`las claves de confianza de módulos no son válidas: ${thrownMessage(e)}`,
			);
			return { ok: false, problem: "no_trusted_keys" } as const;
		}
	};

	/** The stored key, if it still verifies with this build's keys. */
	const currentLicense = async (): Promise<License | null> => {
		const text = await readLicenseKey(ctx);
		if (text === null) return null;
		const checked = checkLicense(text);
		return checked.ok ? checked.license : null;
	};

	const isActive = (manifest: ModuleManifest): boolean => {
		const s = host.status();
		return (
			s.state === "active" &&
			s.id === manifest.id &&
			s.version === manifest.version
		);
	};

	/**
	 * Imports (once) and activates `mod`, recording why when it does not take.
	 * The caller made sure it is eligible.
	 */
	const activate = async (
		mod: Extract<Installed, { verified: true }>,
		files?: Parameters<typeof loadModule>[0]["files"],
	): Promise<void> => {
		if (!mod.ext) {
			if (!files) {
				mod.problem = "load_failed";
				return;
			}
			const loaded = await loadModule({
				manifest: mod.manifest,
				files,
				build: mod.build,
			});
			if (!loaded.ok) {
				mod.problem = "load_failed";
				mod.detail = loaded.detail;
				return;
			}
			mod.ext = loaded.ext;
		}
		const attempt = await host.activate(mod.ext);
		if (attempt.state === "active") {
			mod.problem = null;
			mod.detail = null;
		} else {
			mod.problem = "load_failed";
			mod.detail = "text" in attempt ? detailsOf(attempt.text) : null;
		}
	};

	/** Re-decides the saved module after a key change: activates it or deactivates it. */
	const reconsider = async () => {
		const mod = installed;
		if (!mod?.verified || config.extensionDisabled) return;
		const problem = eligibility({
			manifest: mod.manifest,
			license: await currentLicense(),
			pulsoVersion: ctx.version,
		});
		if (problem) {
			if (isActive(mod.manifest)) await host.deactivate();
			mod.problem = problem;
			mod.detail = null;
			return;
		}
		if (isActive(mod.manifest)) return;
		let bytes: ReadonlyMap<string, Uint8Array> | undefined;
		if (!mod.ext) {
			// Not imported yet (it was saved inactive): read and check it again.
			const again = await readModuleFile();
			if (again?.ok && again.build === mod.build) bytes = again.files;
		}
		await activate(mod, bytes);
	};

	/**
	 * `reconsider` once the key changed: the change stands whatever happens to
	 * the module (a shutdown under way refuses to activate it), and the
	 * answer is the status, which says so.
	 */
	const reconsiderSaved = async () => {
		try {
			await reconsider();
		} catch (e) {
			warn(
				`el módulo no se pudo reconsiderar tras el cambio de clave: ${thrownMessage(e)}`,
			);
			if (installed?.verified) {
				installed.problem = "load_failed";
				installed.detail = detailsOf(reasonOf(e));
			}
		}
	};

	const readModuleFile = async () => {
		let bytes: Uint8Array;
		try {
			bytes = await readFile(file);
		} catch (e) {
			if ((e as { code?: unknown }).code === "ENOENT") return null;
			warn(`no se puede leer ${file}: ${thrownMessage(e)}`);
			return { ok: false, problem: "malformed" } as const;
		}
		return checkModule(bytes);
	};

	/** Writes `bytes` to a new temporary file beside the module's, synced: its path. */
	const writeTemp = async (bytes: Uint8Array): Promise<string> => {
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const temp = join(dir, `.module-${randomUUID()}.tmp`);
		const handle = await open(temp, "wx", 0o600);
		try {
			await handle.writeFile(bytes);
			await handle.sync();
		} catch (e) {
			await handle.close().catch(() => {});
			await rm(temp, { force: true }).catch(() => {});
			throw e;
		}
		await handle.close();
		return temp;
	};
	const syncDir = async () => {
		const handle = await open(dir, "r").catch(() => null);
		if (!handle) return;
		await handle.sync().catch(() => {});
		await handle.close().catch(() => {});
	};
	/** The volume refused the module's file; `lost`: the module that ran before could not come back. */
	const cannotSave = (lost = false) =>
		new PulsoError(
			"conflict",
			lost
				? {
						es: "No se puede guardar el módulo en el volumen de datos (revisa que PULSO_DATA_DIR se pueda escribir) y el anterior no pudo volver a activarse: ningún módulo está activo. Su archivo se conserva; la página de la licencia dice por qué.",
						en: "The module cannot be saved to the data volume (check that PULSO_DATA_DIR is writable) and the previous one could not be turned on again: no module is active. Its file is kept; the license page says why.",
					}
				: {
						es: "No se puede guardar el módulo en el volumen de datos: revisa que PULSO_DATA_DIR se pueda escribir. No se cambió nada.",
						en: "The module cannot be saved to the data volume: check that PULSO_DATA_DIR is writable. Nothing was changed.",
					},
		);

	/**
	 * After a new module was activated but its file could not be saved: the
	 * one active before comes back, or none runs. A new version that migrated
	 * keeps the old one out (its data is newer): then nothing is active and
	 * the saved module says why.
	 */
	const undo = async (before: Extension | null, previous: Installed | null) => {
		if (!before) {
			await host.deactivate();
			return;
		}
		let why: Text = {
			es: "el módulo anterior no volvió a activarse",
			en: "the previous module did not turn on again",
		};
		try {
			const attempt = await host.activate(before);
			if (attempt.state === "active" && host.active()?.ext === before) return;
			if ("text" in attempt) why = attempt.text;
		} catch (e) {
			// A shutdown that began meanwhile refuses it: the new one still goes.
			why = reasonOf(e);
		}
		warn(`el módulo anterior no volvió a activarse: ${why.en}`);
		await host.deactivate();
		if (previous?.verified) {
			previous.problem = "load_failed";
			previous.detail = detailsOf(why);
		}
	};

	const tellModule = async (
		actor: Actor,
		change: "module_installed" | "module_removed",
		manifest: ModuleManifest,
	) => {
		// The file is already in place: an event that fails is logged, the change stands.
		await recordModuleChange(ctx, actor, {
			change,
			moduleId: manifest.id,
			moduleVersion: manifest.version,
		}).catch((e: unknown) =>
			warn(`no se pudo anotar el cambio del módulo: ${thrownMessage(e)}`),
		);
	};

	const status = async (
		locale: Locale = DEFAULT_LOCALE,
	): Promise<LicenseStatus> => {
		const stored = await readLicenseKey(ctx);
		const checked = stored === null ? null : checkLicense(stored);
		const license = checked?.ok ? checked.license : null;
		const mod = installed;
		let module: LicenseStatus["module"] = null;
		if (mod?.verified) {
			const { manifest } = mod;
			const hostStatus = host.status();
			const active = isActive(manifest);
			let problem: Problem | null = mod.problem;
			let detail: Text | null = mod.detail;
			if (!active && !config.extensionDisabled && problem === null) {
				problem = "load_failed";
				if (
					(hostStatus.state === "failed" ||
						hostStatus.state === "incompatible") &&
					hostStatus.id === manifest.id
				)
					detail = detailsOf(hostStatus.text);
			}
			module = {
				id: manifest.id,
				version: manifest.version,
				pulso: manifest.pulso,
				publishedAt: manifest.publishedAt,
				state: config.extensionDisabled
					? "disabled"
					: active
						? "active"
						: "inactive",
				problem: config.extensionDisabled || active ? null : problem,
				detail:
					config.extensionDisabled || active || !detail
						? null
						: textIn(detail, locale),
			};
		} else if (mod) {
			module = {
				id: null,
				version: null,
				pulso: null,
				publishedAt: null,
				state: config.extensionDisabled ? "disabled" : "inactive",
				problem: config.extensionDisabled ? null : mod.problem,
				detail: null,
			};
		}
		return {
			license:
				license && stored
					? {
							buyer: license.buyer,
							edition: license.edition,
							updatesUntil: license.updatesUntil,
							last6: stored.trim().slice(-6),
							expired:
								todayIn(config.timeZone, ctx.now()) > license.updatesUntil,
						}
					: null,
			module,
		};
	};

	const admin = (actor: Actor) =>
		assertCan(ctx, actor, "instance.manage", instance);
	/**
	 * `work` as an installation admin, in its turn. The turn is taken when the call is made, not
	 * when the permission check answers: two checks are reads that a pool (PostgreSQL) may answer
	 * in any order, and the upload made last must be the one that ends active. A refusal does not
	 * wait for the work in progress; its turn then passes without doing anything.
	 */
	const asAdmin = <T>(actor: Actor, work: () => Promise<T>): Promise<T> => {
		const allowed = admin(actor);
		const run = locked(async () => {
			await allowed;
			return work();
		});
		return allowed.then(() => run);
	};

	return {
		boot: () =>
			locked(async () => {
				// A key saved in plain (before keys were encrypted) is encrypted
				// once; if the database refuses, it is still read as it is.
				await encryptLegacyLicenseKey(ctx).catch((e: unknown) =>
					warn(thrownMessage(e)),
				);
				// A temporary file left by a power cut is never the module.
				const names = await readdir(dir).catch(() => [] as string[]);
				for (const name of names)
					if (TEMP_FILE.test(name))
						await rm(join(dir, name), { force: true }).catch(() => {});
				const read = await readModuleFile();
				if (!read) return;
				if (!read.ok) {
					installed = { verified: false, problem: read.problem, detail: null };
					warn(
						`el módulo guardado no es válido (${read.problem}): Pulso arranca sin él`,
					);
					return;
				}
				const mod: Extract<Installed, { verified: true }> = {
					verified: true,
					manifest: read.manifest,
					build: read.build,
					ext: null,
					problem: null,
					detail: null,
				};
				installed = mod;
				if (config.extensionDisabled) {
					warn(
						"PULSO_EXTENSION_DISABLED=1: Pulso arranca sin cargar el módulo",
					);
					return;
				}
				const problem = eligibility({
					manifest: mod.manifest,
					license: await currentLicense(),
					pulsoVersion: ctx.version,
				});
				if (problem) {
					mod.problem = problem;
					warn(
						`el módulo ${mod.manifest.id} ${mod.manifest.version} no se activa (${problem})`,
					);
					return;
				}
				try {
					await activate(mod, read.files);
				} catch (e) {
					mod.problem = "load_failed";
					mod.detail = detailsOf(reasonOf(e));
				}
				if (mod.problem)
					warn(
						`el módulo ${mod.manifest.id} ${mod.manifest.version} no se activó: ${mod.detail?.en ?? mod.problem}`,
					);
			}).catch((e: unknown) => {
				// Never keeps Pulso from starting: it starts without the module.
				warn(`no se pudo cargar el módulo: ${thrownMessage(e)}`);
			}),

		status,

		setKey(actor, text, locale) {
			return asAdmin(actor, async () => {
				const checked = checkLicense(text);
				if (!checked.ok) throw refusal(checked.problem);
				// A key that would activate the saved module, while Pulso closes:
				// refused before anything is saved, so the 503 tells the truth.
				const mod = installed;
				if (
					host.isClosing() &&
					mod?.verified &&
					!config.extensionDisabled &&
					!isActive(mod.manifest) &&
					eligibility({
						manifest: mod.manifest,
						license: checked.license,
						pulsoVersion: ctx.version,
					}) === null
				)
					throw new HostClosingError();
				await saveLicenseKey(ctx, actor, {
					key: text.trim(),
					edition: checked.license.edition,
				});
				await reconsiderSaved();
				return status(locale);
			});
		},

		removeKey(actor, locale) {
			return asAdmin(actor, async () => {
				await clearLicenseKey(ctx, actor);
				await reconsiderSaved();
				return status(locale);
			});
		},

		installModule(actor, bytes, locale) {
			return asAdmin(actor, async () => {
				// During a shutdown no module is installed, not even inactive (503 upstream).
				if (host.isClosing()) throw new HostClosingError();
				const checked = checkModule(bytes);
				if (!checked.ok) throw refusal(checked.problem);
				const { manifest, build, files } = checked;
				const previous = installed;
				const activeNow = host.status().state === "active";
				// The very file already active: nothing to do.
				if (
					previous?.verified &&
					previous.build === build &&
					isActive(manifest)
				)
					return status(locale);
				const problem = eligibility({
					manifest,
					license: await currentLicense(),
					pulsoVersion: ctx.version,
				});
				if (problem === "other_version")
					throw refusal(problem, { version: minorOf(ctx.version) });
				const keptInactive =
					problem !== null && KEPT_INACTIVE.has(problem) && !activeNow;
				if (problem && !keptInactive) throw refusal(problem);
				const mod: Extract<Installed, { verified: true }> = {
					verified: true,
					manifest,
					build,
					ext: null,
					problem,
					detail: null,
				};
				// Imported before anything is written or deactivated.
				if (!keptInactive && !config.extensionDisabled) {
					const loaded = await loadModule({ manifest, files, build });
					if (!loaded.ok)
						throw refusal("load_failed", {
							detail: textIn(loaded.detail, locale ?? DEFAULT_LOCALE),
						});
					mod.ext = loaded.ext;
				}
				let temp: string;
				try {
					temp = await writeTemp(bytes);
				} catch (e) {
					warn(`no se pudo escribir el módulo en ${dir}: ${thrownMessage(e)}`);
					throw cannotSave();
				}
				const before = host.active()?.ext ?? null;
				if (mod.ext && !config.extensionDisabled) {
					let attempt: Awaited<ReturnType<ExtensionHost["activate"]>>;
					try {
						attempt = await host.activate(mod.ext);
					} catch (e) {
						await rm(temp, { force: true }).catch(() => {});
						throw e;
					}
					if (attempt.state !== "active") {
						await rm(temp, { force: true }).catch(() => {});
						throw refusal("load_failed", {
							detail:
								"text" in attempt
									? detailOf(textIn(attempt.text, locale ?? DEFAULT_LOCALE))
									: null,
						});
					}
				}
				try {
					await move(temp, file);
					await syncDir();
				} catch (e) {
					warn(`no se pudo guardar el módulo en ${file}: ${thrownMessage(e)}`);
					await rm(temp, { force: true }).catch(() => {});
					// The new one never runs without its file: back to what ran before.
					if (mod.ext && isActive(manifest)) await undo(before, previous);
					throw cannotSave(before !== null && host.active()?.ext !== before);
				}
				installed = mod;
				await tellModule(actor, "module_installed", manifest);
				return status(locale);
			});
		},

		removeModule(actor, locale) {
			return asAdmin(actor, async () => {
				const mod = installed;
				if (!mod) return status(locale);
				// Also when it is not active: a failure it left is cleared (C7).
				await host.deactivate();
				try {
					await rm(file, { force: true });
				} catch (e) {
					warn(`no se pudo borrar ${file}: ${thrownMessage(e)}`);
					if (mod.verified) {
						mod.problem = "load_failed";
						mod.detail = {
							es: "Desactivado; su archivo no se pudo borrar.",
							en: "Turned off; its file could not be deleted.",
						};
					}
					throw new PulsoError("conflict", {
						es: "El módulo está desactivado, pero no se pudo borrar su archivo del volumen de datos: volvería a cargarse en el próximo arranque. Revisa que PULSO_DATA_DIR se pueda escribir.",
						en: "The module is off, but its file could not be deleted from the data volume: it would load again at the next start. Check that PULSO_DATA_DIR is writable.",
					});
				}
				installed = null;
				if (mod.verified)
					await tellModule(actor, "module_removed", mod.manifest);
				return status(locale);
			});
		},
	};
}
