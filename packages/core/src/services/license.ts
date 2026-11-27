import {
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

// The installation's license key, in its settings. Core never verifies it
// (that needs Node's crypto): the server does, before saving, and every time
// it reads it. The key never leaves through a DTO, an event or a log.

const SETTING_KEY = "license_key";
const instance = { type: "instance" } as const;

/** The stored license key, or `null`: for the server, which verifies it. Never hand it to a client. */
export async function readLicenseKey(db: DbOrTx): Promise<string | null> {
	const [row] = await db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, SETTING_KEY))
		.limit(1);
	return row?.value ?? null;
}

/**
 * Saves a key the server already verified, in place of any other
 * (administrators of the installation). The event says the edition only.
 */
export async function saveLicenseKey(
	ctx: Ctx,
	actor: Actor,
	input: SaveLicenseKeyInput,
): Promise<void> {
	await assertCan(ctx, actor, "instance.manage", instance);
	const data = parseInput(SaveLicenseKeyInputSchema, input);
	await runTx(ctx, async (tx) => {
		await assertCan(ctx, actor, "instance.manage", instance, tx);
		await tx
			.insert(instanceSettings)
			.values({ key: SETTING_KEY, value: data.key })
			.onConflictDoUpdate({
				target: instanceSettings.key,
				set: { value: data.key },
			});
		await recordAdminEvent(ctx, tx, actor, {
			kind: "license.changed",
			workspaceId: null,
			projectId: null,
			targetId: null,
			data: { change: "key_set", edition: data.edition },
		});
	});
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
