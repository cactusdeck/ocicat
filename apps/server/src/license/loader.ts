import type { ModuleManifest, Text } from "@cactusdeck/pulso-shared";
import type { Extension, ExtensionParts, HostApi } from "../extensions/types";

/** What a verified module file holds, as `verifyModule` answers it. */
export type VerifiedModule = {
	manifest: ModuleManifest;
	files: ReadonlyMap<string, Uint8Array>;
	build: string;
};

/** The longest host message the license page shows. */
export const DETAIL_MAX = 300;

/** `message` on one line and at most 300 characters. */
export const detailOf = (message: string): string => {
	const line = message.replace(/\s+/g, " ").trim();
	return line.length > DETAIL_MAX ? `${line.slice(0, DETAIL_MAX - 1)}…` : line;
};

/** Both sides of a reason, each as `detailOf` leaves it. */
export const detailsOf = (text: Text): Text => ({
	es: detailOf(text.es),
	en: detailOf(text.en),
});

const messageOf = (e: unknown): string =>
	e instanceof Error ? e.message : String(e);

/** The media types the chunk's files are served with; any other extension is a 404. */
const WEB_TYPES: Readonly<Record<string, string>> = {
	js: "text/javascript; charset=utf-8",
	mjs: "text/javascript; charset=utf-8",
	css: "text/css; charset=utf-8",
	json: "application/json",
	svg: "image/svg+xml",
	png: "image/png",
	woff2: "font/woff2",
};

/** The media type of `path` by its extension, or `null`. */
export function webType(path: string): string | null {
	const dot = path.lastIndexOf(".");
	if (dot < 0 || path.lastIndexOf("/") > dot) return null;
	return WEB_TYPES[path.slice(dot + 1)] ?? null;
}

/**
 * The chunk of a signed module, served from its verified files under the
 * folder of `manifest.web` (never the server file): the entry is
 * `manifest.web` relative to that folder. Paths match the manifest's to the
 * byte (no case folding: the files live in memory, not on a disk).
 */
function webOf(
	module: VerifiedModule,
): NonNullable<ExtensionParts["web"]> | null {
	const { web, server } = module.manifest;
	if (web === undefined) return null;
	const slash = web.lastIndexOf("/");
	const folder = slash < 0 ? "" : web.slice(0, slash + 1);
	return {
		entry: web.slice(folder.length),
		async asset(path) {
			const full = `${folder}${path}`;
			if (full === server) return null;
			const type = webType(full);
			const body = module.files.get(full);
			if (!type || !body) return null;
			return { body, type };
		},
	};
}

/**
 * `parts` with `web` in place of its own (none: `undefined`), as they are
 * when nothing changes. Otherwise a view over the very object: its methods,
 * of its prototype too, are called on it (a class's private state works),
 * and only `web` reads differently.
 */
function withWeb(
	parts: ExtensionParts,
	web: ExtensionParts["web"] | null,
): ExtensionParts {
	if (parts.web === undefined && !web) return parts;
	const served = web ?? undefined;
	return new Proxy(parts, {
		get(target, key) {
			if (key === "web") return served;
			const value: unknown = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
		has: (target, key) =>
			key === "web" ? served !== undefined : Reflect.has(target, key),
	});
}

/**
 * Imports a verified module from its bytes in memory (a `data:` URL: the
 * file on disk is never read again) and checks that its default export is
 * the `Extension` the manifest names: same id, version and contract.
 * Otherwise, or when importing throws, `load_failed` with the reason.
 *
 * The extension handed back carries the manifest's sha256 as `build` and
 * wraps `setup`: with `manifest.web` the chunk is served from the verified
 * files (a `web` of the module's own is ignored, with a warning); without
 * it, there is none. Node keeps every distinct module imported until the
 * process ends (one per version loaded), and the same bytes give back the
 * same instance, its module-level state included.
 */
export async function loadModule(
	module: VerifiedModule,
): Promise<
	| { ok: true; ext: Extension }
	| { ok: false; problem: "load_failed"; detail: Text }
> {
	const { manifest, files, build } = module;
	const failed = (detail: Text) =>
		({ ok: false, problem: "load_failed", detail: detailsOf(detail) }) as const;
	const code = files.get(manifest.server);
	if (!code)
		return failed({
			es: "Falta el archivo del servidor del módulo.",
			en: "The module's server file is missing.",
		});
	let imported: { default?: unknown };
	try {
		imported = await import(
			/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
		);
	} catch (e) {
		return failed({
			es: `No se pudo cargar el módulo: ${messageOf(e)}`,
			en: `The module could not be loaded: ${messageOf(e)}`,
		});
	}
	const own = imported.default as Partial<Extension> | null | undefined;
	if (
		typeof own !== "object" ||
		own === null ||
		typeof own.setup !== "function"
	)
		return failed({
			es: "El módulo no exporta por defecto una extensión (id, version, apiVersion y setup).",
			en: "The module's default export is not an extension (id, version, apiVersion and setup).",
		});
	if (
		own.id !== manifest.id ||
		own.version !== manifest.version ||
		own.apiVersion !== manifest.apiVersion
	)
		return failed({
			es: `El módulo dice ser ${String(own.id)} ${String(own.version)} (contrato ${String(own.apiVersion)}) y su manifiesto ${manifest.id} ${manifest.version} (contrato ${manifest.apiVersion}).`,
			en: `The module says it is ${String(own.id)} ${String(own.version)} (contract ${String(own.apiVersion)}) and its manifest says ${manifest.id} ${manifest.version} (contract ${manifest.apiVersion}).`,
		});
	const setup = own.setup.bind(own);
	const web = webOf(module);
	const ext: Extension = {
		id: manifest.id,
		version: manifest.version,
		apiVersion: manifest.apiVersion,
		build,
		async setup(host: HostApi) {
			const parts = await setup(host);
			if (typeof parts !== "object" || parts === null) return parts;
			if (parts.web !== undefined)
				host.log.warn(
					web
						? "ignoring web from setup: the chunk is served from the signed files of the module"
						: "ignoring web from setup: the manifest of the module has no web chunk",
				);
			return withWeb(parts, web);
		},
	};
	return { ok: true, ext };
}
