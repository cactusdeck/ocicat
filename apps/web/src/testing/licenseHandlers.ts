import {
	LicenseKeyInput,
	type LicenseProblem,
	type LicenseStatus,
	type UserDTO,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";
/** The server cuts a module's body here (`MODULE_MAX_BYTES`). */
const MODULE_MAX_BYTES = 10 * 1024 * 1024;

type Module = NonNullable<LicenseStatus["module"]>;
type Refusal = { problem: LicenseProblem; detail?: string };

/** The license page as the fake server keeps it. */
export interface FakeLicense {
	status: LicenseStatus;
	/** Keys the fake accepts, by their text, and what the license then says (`last6` is taken from the key). */
	keys: Record<string, Omit<NonNullable<LicenseStatus["license"]>, "last6">>;
	/** Module files by their text: what the module then is, or the problem the server refuses it with. */
	modules: Record<string, Module | Refusal>;
}

export const makeFakeLicense = (
	over: Partial<FakeLicense> = {},
): FakeLicense => ({
	status: { license: null, module: null },
	keys: {},
	modules: {},
	...over,
});

/** The Spanish side of the server's texts (`PROBLEM_MESSAGES`): the web words them itself. */
const MESSAGES: Record<LicenseProblem, string> = {
	no_trusted_keys: "Esta compilación todavía no acepta licencias.",
	malformed: "El archivo o la clave no tiene el formato esperado.",
	too_large: "El archivo supera el máximo de 10 MB.",
	unknown_key:
		"Está firmado con una clave que esta versión de Pulso no conoce.",
	bad_signature: "La firma no es válida: el archivo o la clave fue modificado.",
	bad_files: "Los archivos del módulo no coinciden con su manifiesto.",
	other_version: "Este módulo es para otra versión de Pulso.",
	other_api: "Este módulo usa otra versión del contrato de módulos de Pulso.",
	no_license: "Falta una clave de licencia válida para activar el módulo.",
	after_updates:
		"Este módulo salió después de tu periodo de actualizaciones. Usa el módulo anterior o renueva.",
	load_failed: "El módulo no se pudo cargar ni activar.",
};

export interface LicenseHandlerHelpers {
	err(
		status: number,
		code: string,
		message: string,
		details?: unknown,
	): Response;
	failure(method: string, path: string): Response | null;
	me(): UserDTO | null;
	unauth(): Response;
	forbidden(): Response;
}

/**
 * «Administración → Licencia», in the server's order (`routes/license.ts`): session (401),
 * installation admin (403) before the body is read, the 10 MB cut (413), then the key or file
 * (422 with `details.problem`). No answer carries the key: its last 6 characters at most.
 * Every change moves `instance.extension` the way the module's state does.
 */
export function licenseHandlers(db: FakeDb, h: LicenseHandlerHelpers) {
	const gate = () => {
		const user = h.me();
		if (!user) return h.unauth();
		if (!user.isInstanceAdmin) return h.forbidden();
		return null;
	};
	const refuse = (problem: LicenseProblem, details: object = {}) =>
		h.err(422, "validation", MESSAGES[problem], { problem, ...details });
	/** `<major>.<minor>` of the Pulso that runs. */
	const minor = () =>
		/^(\d+\.\d+)\./.exec(db.instance.version)?.[1] ?? db.instance.version;
	const answer = () => {
		const m = db.license.status.module;
		db.instance = {
			...db.instance,
			extension:
				m?.state === "active" && m.id && m.version
					? { id: m.id, version: m.version, web: null }
					: null,
		};
		return HttpResponse.json(db.license.status);
	};
	const record = (method: string, path: string) =>
		db.calls.push({ method, path, body: undefined });

	return [
		http.get(`${BASE}/admin/license`, () => {
			const denied = gate();
			if (denied) return denied;
			db.reads.push("/admin/license");
			return HttpResponse.json(db.license.status);
		}),
		http.put(`${BASE}/admin/license/key`, async ({ request }) => {
			const denied = gate();
			if (denied) return denied;
			// Recorded without the key: nothing keeps it but the fake's own list.
			record("PUT", "/admin/license/key");
			const bad = h.failure("PUT", "/admin/license/key");
			if (bad) return bad;
			const parsed = LicenseKeyInput.safeParse(
				await request.json().catch(() => undefined),
			);
			if (!parsed.success) return refuse("malformed", { field: "key" });
			const key = parsed.data.key.trim();
			const license = db.license.keys[key];
			if (!license) return refuse("malformed");
			const module = db.license.status.module;
			db.license.status = {
				license: { ...license, last6: key.slice(-6) },
				// A module kept inactive for want of a key goes active with one.
				module:
					module?.state === "inactive" && module.problem === "no_license"
						? { ...module, state: "active", problem: null, detail: null }
						: module,
			};
			return answer();
		}),
		http.delete(`${BASE}/admin/license/key`, () => {
			const denied = gate();
			if (denied) return denied;
			record("DELETE", "/admin/license/key");
			const bad = h.failure("DELETE", "/admin/license/key");
			if (bad) return bad;
			const module = db.license.status.module;
			db.license.status = {
				license: null,
				module:
					module?.state === "active"
						? { ...module, state: "inactive", problem: "no_license" }
						: module,
			};
			return answer();
		}),
		http.post(`${BASE}/admin/license/module`, async ({ request }) => {
			const denied = gate();
			if (denied) return denied;
			record("POST", "/admin/license/module");
			const bad = h.failure("POST", "/admin/license/module");
			if (bad) return bad;
			const bytes = new Uint8Array(await request.arrayBuffer());
			if (bytes.byteLength > MODULE_MAX_BYTES)
				return h.err(413, "too_large", "La petición es demasiado grande");
			const found = db.license.modules[new TextDecoder().decode(bytes)];
			if (!found) return refuse("malformed");
			if ("state" in found) {
				// Kept inactive only with none active (C13): else refused, the active one stays.
				if (
					found.state === "inactive" &&
					(found.problem === "no_license" ||
						found.problem === "after_updates") &&
					db.license.status.module?.state === "active"
				)
					return refuse(found.problem);
				db.license.status = { ...db.license.status, module: found };
				return answer();
			}
			return found.problem === "other_version"
				? refuse("other_version", { version: minor() })
				: refuse(found.problem, found.detail ? { detail: found.detail } : {});
		}),
		http.delete(`${BASE}/admin/license/module`, () => {
			const denied = gate();
			if (denied) return denied;
			record("DELETE", "/admin/license/module");
			const bad = h.failure("DELETE", "/admin/license/module");
			if (bad) return bad;
			db.license.status = { ...db.license.status, module: null };
			return answer();
		}),
	];
}
