import {
	PulsoError,
	type SaveLicenseKeyInput,
	SaveLicenseKeyInput as SaveLicenseKeyInputSchema,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { instanceSettings } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { assertCan } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { parseInput } from "./validate";

// The installation's license key, in its settings, encrypted with
// `ctx.secrets` (the installation's `secret.key`, like the SMTP password).
// Core never verifies it (that needs Node's crypto): the server does, before
// saving, and every time it reads it. The key never leaves through a DTO, an
// event or a log: a failed write is rethrown without the driver's error,
// which names the statement's values.

const SETTING_KEY = "license_key";
const instance = { type: "instance" } as const;

/** Every key begins so; an encrypted one never does (a key saved in plain before it was encrypted). */
const isPlain = (stored: string): boolean => stored.startsWith("PULSO1.");

async function storedValue(db: DbOrTx): Promise<string | null> {
	const [row] = await db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, SETTING_KEY))
		.limit(1);
	return row?.value ?? null;
}

/**
 * What a failed write of the key may say: our own refusals as they are,
 * anything else as a fixed sentence and, at most, the driver's error code.
 */
function unsaved(e: unknown, what: string): Error {
	if (e instanceof PulsoError) return e;
	let code: string | null = null;
	let at: unknown = e;
	for (let i = 0; i < 4 && at && code === null; i++) {
		const c = (at as { code?: unknown }).code;
		if (typeof c === "string" && /^[A-Z0-9_]{2,40}$/.test(c)) code = c;
		at = (at as { cause?: unknown }).cause;
	}
	return new Error(`${what}${code ? ` (${code})` : ""}.`);
}

/**
 * The stored license key, decrypted, or `null`: none, or one this
 * installation's `secret.key` cannot read (said in the log, never the value).
 * For the server, which verifies it. Never hand it to a client.
 */
export async function readLicenseKey(ctx: Ctx): Promise<string | null> {
	const stored = await storedValue(ctx.db);
	if (stored === null) return null;
	if (isPlain(stored)) return stored;
	try {
		return await ctx.secrets.decrypt(stored);
	} catch {
		ctx.log.warn(
			"La clave de licencia guardada no se puede descifrar con este secret.key (¿una base restaurada sin el suyo?): vuelve a pegarla en Administración → Licencia.",
		);
		return null;
	}
}

/**
 * Encrypts a key saved in plain (before keys were encrypted), once, at boot:
 * `true` when it did. Leaves it as it is if it changed meanwhile.
 */
export async function encryptLegacyLicenseKey(ctx: Ctx): Promise<boolean> {
	const stored = await storedValue(ctx.db);
	if (stored === null || !isPlain(stored)) return false;
	try {
		// Encrypted before the transaction: no crypto inside it.
		const sealed = await ctx.secrets.encrypt(stored);
		return await runTx(ctx, async (tx) => {
			if ((await storedValue(tx)) !== stored) return false;
			await tx
				.update(instanceSettings)
				.set({ value: sealed })
				.where(eq(instanceSettings.key, SETTING_KEY));
			return true;
		});
	} catch (e) {
		throw unsaved(e, "No se pudo cifrar la clave de licencia guardada");
	}
}

/**
 * Saves a key the server already verified, encrypted, in place of any other
 * (administrators of the installation). The event says the edition only.
 */
export async function saveLicenseKey(
	ctx: Ctx,
	actor: Actor,
	input: SaveLicenseKeyInput,
): Promise<void> {
	await assertCan(ctx, actor, "instance.manage", instance);
	const data = parseInput(SaveLicenseKeyInputSchema, input);
	try {
		// Encrypted before the transaction: no crypto inside it.
		const sealed = await ctx.secrets.encrypt(data.key);
		await runTx(ctx, async (tx) => {
			await assertCan(ctx, actor, "instance.manage", instance, tx);
			await tx
				.insert(instanceSettings)
				.values({ key: SETTING_KEY, value: sealed })
				.onConflictDoUpdate({
					target: instanceSettings.key,
					set: { value: sealed },
				});
			await recordAdminEvent(ctx, tx, actor, {
				kind: "license.changed",
				workspaceId: null,
				projectId: null,
				targetId: null,
				data: { change: "key_set", edition: data.edition },
			});
		});
	} catch (e) {
		throw unsaved(e, "No se pudo guardar la clave de licencia");
	}
}

/** Removes the key (administrators of the installation); without one, nothing happens and nothing is said. */
export async function clearLicenseKey(ctx: Ctx, actor: Actor): Promise<void> {
	await assertCan(ctx, actor, "instance.manage", instance);
	await runTx(ctx, async (tx) => {
		await assertCan(ctx, actor, "instance.manage", instance, tx);
		const removed = await tx
			.delete(instanceSettings)
			.where(eq(instanceSettings.key, SETTING_KEY))
			.returning({ key: instanceSettings.key });
		if (removed.length === 0) return;
		await recordAdminEvent(ctx, tx, actor, {
			kind: "license.changed",
			workspaceId: null,
			projectId: null,
			targetId: null,
			data: { change: "key_removed" },
		});
	});
}

/**
 * Says who installed or removed the module (a file, not a row): one event
 * in its own transaction, once the server is done with the file
 * (administrators of the installation).
 */
export async function recordModuleChange(
	ctx: Ctx,
	actor: Actor,
	change: {
		change: "module_installed" | "module_removed";
		moduleId: string;
		moduleVersion: string;
	},
): Promise<void> {
	await assertCan(ctx, actor, "instance.manage", instance);
	await runTx(ctx, async (tx) => {
		await assertCan(ctx, actor, "instance.manage", instance, tx);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "license.changed",
			workspaceId: null,
			projectId: null,
			targetId: null,
			data: {
				change: change.change,
				moduleId: change.moduleId,
				moduleVersion: change.moduleVersion,
			},
		});
	});
}
