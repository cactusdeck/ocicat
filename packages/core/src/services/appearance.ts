import {
	BRAND_ASSET_MAX_BYTES,
	BRAND_ASSET_PURPOSES,
	BRAND_ASSET_TYPES,
	BRAND_IMAGE_MAX_SIDE,
	type BrandAssetDTO,
	type BrandAssetPurpose,
	DEFAULT_ACCENT,
	DEFAULT_PRIORITY_APPEARANCE,
	InstanceAppearance,
	imageSize,
	LOGIN_IMAGE_MAX_BYTES,
	OcicatError,
	resolveTheme,
	sniffImageType,
	type ThemeDTO,
	UpdateInstanceAppearanceInput,
	UpdateWorkspaceAppearanceInput,
	type WeekStart,
	WorkspaceAppearance,
} from "@ocicat/shared";
import { and, eq, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { brandAssets, instanceSettings, workspaces } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import { defaultInstallationName, installationNamed } from "../extensions";
import { assertCan } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { allWorkspaceIds, announce } from "./realtime";
import { parseInput } from "./validate";

/**
 * Everything but the name, which lives in its own `instance_name` setting. The
 * sign-in image and the background tint came later: a value stored before them
 * reads as no image and tinted backgrounds (what it looked like). The defaults
 * live only on this reading side; the update input has none, or a partial save
 * would fill them in and undo what was chosen.
 */
const StoredInstanceAppearance = InstanceAppearance.omit({ name: true }).extend(
	{
		loginImageId: InstanceAppearance.shape.loginImageId.default(null),
		tintBackgrounds: InstanceAppearance.shape.tintBackgrounds.default(true),
	},
);
type StoredInstanceAppearance = ReturnType<
	typeof StoredInstanceAppearance.parse
>;

const DEFAULTS: StoredInstanceAppearance = {
	accent: DEFAULT_ACCENT,
	logoLightId: null,
	logoDarkId: null,
	faviconId: null,
	loginImageId: null,
	tintBackgrounds: true,
	priorities: DEFAULT_PRIORITY_APPEARANCE,
	weekStartsOn: 1,
};

/** A space's appearance stored before the background tint existed inherits it. */
const StoredWorkspaceAppearance = WorkspaceAppearance.extend({
	tintBackgrounds: WorkspaceAppearance.shape.tintBackgrounds.default(null),
});

const NO_WORKSPACE_APPEARANCE: WorkspaceAppearance = {
	accent: null,
	logoLightId: null,
	logoDarkId: null,
	tintBackgrounds: null,
};

async function readSettings(db: DbOrTx) {
	const rows = await db.select().from(instanceSettings);
	return new Map(rows.map((r) => [r.key, r.value]));
}

/** Unreadable stored values already reported, so a public read cannot flood the log. */
const reported = new Set<string>();
const REPORTED_MAX = 100;

function parseStored<T>(
	ctx: Pick<Ctx, "log">,
	what: string,
	raw: string | null | undefined,
	parse: (value: unknown) => T | null,
	fallback: T,
): T {
	if (raw === null || raw === undefined) return fallback;
	try {
		const parsed = parse(JSON.parse(raw));
		if (parsed !== null) return parsed;
	} catch {
		// falls through to the warning
	}
	const key = `${what}\u0000${raw}`;
	if (!reported.has(key)) {
		if (reported.size >= REPORTED_MAX) reported.clear();
		reported.add(key);
		ctx.log.warn(
			`[ocicat] the stored ${what} is not valid; using the defaults`,
		);
	}
	return fallback;
}

function instanceFrom(
	ctx: Pick<Ctx, "log"> & Partial<Pick<Ctx, "hooks">>,
	settings: Map<string, string>,
): InstanceAppearance {
	const rest = parseStored(
		ctx,
		"installation appearance",
		settings.get("appearance"),
		(v) => {
			const r = StoredInstanceAppearance.safeParse(v);
			return r.success ? r.data : null;
		},
		DEFAULTS,
	);
	return {
		name: settings.get("instance_name") ?? defaultInstallationName(ctx),
		...rest,
	};
}

function workspaceFrom(
	ctx: Pick<Ctx, "log">,
	raw: string | null,
): WorkspaceAppearance {
	return parseStored(
		ctx,
		"workspace appearance",
		raw,
		(v) => {
			const r = StoredWorkspaceAppearance.safeParse(v);
			return r.success ? r.data : null;
		},
		NO_WORKSPACE_APPEARANCE,
	);
}

const versionOf = (settings: Map<string, string>): number => {
	const n = Number(settings.get("theme_version"));
	return Number.isInteger(n) && n >= 0 ? n : 0;
};

/** The appearance of the installation; no rows or an unreadable value give the defaults. */
export async function getInstanceAppearance(
	ctx: Pick<Ctx, "db" | "log">,
): Promise<InstanceAppearance> {
	return instanceFrom(ctx, await readSettings(ctx.db));
}

/** The first day of the week, which belongs to the installation. */
export async function getWeekStartsOn(
	ctx: Pick<Ctx, "db" | "log">,
): Promise<WeekStart> {
	return (await getInstanceAppearance(ctx)).weekStartsOn;
}

const brandPath = (id: string | null) => (id === null ? null : `/brand/${id}`);

function buildTheme(
	version: number,
	workspaceId: string | null,
	base: InstanceAppearance,
	own: WorkspaceAppearance | null,
): ThemeDTO {
	const accent = own?.accent ?? base.accent;
	const tintBackgrounds = own?.tintBackgrounds ?? base.tintBackgrounds;
	const { colors, adjusted } = resolveTheme(accent, {
		tint: tintBackgrounds,
	});
	// The logos go as a pair: a space with either logo of its own shows its own pair (the client
	// falls back to its light logo in dark mode), never the installation's other logo.
	const logos =
		own && (own.logoLightId !== null || own.logoDarkId !== null) ? own : base;
	return {
		version,
		workspaceId,
		name: base.name,
		accent,
		colors,
		adjusted,
		logo: {
			light: brandPath(logos.logoLightId),
			dark: brandPath(logos.logoDarkId),
		},
		favicon: brandPath(base.faviconId),
		// Always the installation's: a space has no sign-in screen of its own.
		loginImage: brandPath(base.loginImageId),
		tintBackgrounds,
		priorities: base.priorities,
		weekStartsOn: base.weekStartsOn,
	};
}

/** Public: what an unauthenticated screen paints. */
export async function getInstanceTheme(
	ctx: Pick<Ctx, "db" | "log">,
): Promise<ThemeDTO> {
	const settings = await readSettings(ctx.db);
	return buildTheme(
		versionOf(settings),
		null,
		instanceFrom(ctx, settings),
		null,
	);
}

async function workspaceRow(db: DbOrTx, workspaceId: string) {
	const [row] = await db
		.select()
		.from(workspaces)
		.where(eq(workspaces.id, workspaceId))
		.limit(1);
	if (!row)
		throw new OcicatError("not_found", {
			es: "No encontramos ese espacio",
			en: "We could not find that workspace",
		});
	return row;
}

/** The theme of a workspace: its accent and logos over those of the installation. */
export async function getWorkspaceTheme(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
): Promise<ThemeDTO> {
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId,
	});
	const settings = await readSettings(ctx.db);
	const ws = await workspaceRow(ctx.db, workspaceId);
	return buildTheme(
		versionOf(settings),
		ws.id,
		instanceFrom(ctx, settings),
		workspaceFrom(ctx, ws.appearance),
	);
}

export async function getWorkspaceAppearance(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
): Promise<WorkspaceAppearance> {
	await assertCan(ctx, actor, "workspace.manage", {
		type: "workspace",
		workspaceId,
	});
	const ws = await workspaceRow(ctx.db, workspaceId);
	return workspaceFrom(ctx, ws.appearance);
}

const badAsset = (field: string) =>
	new OcicatError(
		"validation",
		field === "loginImageId"
			? {
					es: "Esa imagen no existe o no es de la instalación",
					en: "That image does not exist or does not belong to the installation",
				}
			: {
					es: "Ese logo no existe o no es de este dueño",
					en: "That logo does not exist or does not belong to this owner",
				},
		{ field },
	);

/** The largest image each appearance field takes: a sign-in image may not end up as a logo. */
const maxBytesOf = (field: string) =>
	field === "loginImageId" ? LOGIN_IMAGE_MAX_BYTES : BRAND_ASSET_MAX_BYTES;

const tooBigFor = (field: string) =>
	new OcicatError(
		"validation",
		field === "loginImageId"
			? {
					es: "La imagen supera el máximo de 2 MB",
					en: "The image is over the 2 MB limit",
				}
			: {
					es: "Esa imagen supera el máximo de 512 KB de un logo",
					en: "That image is over the 512 KB limit for a logo",
				},
		{ field, max: maxBytesOf(field) },
	);

/**
 * Every id must be a brand asset of `ownerId` (null = the installation) no
 * larger than its field takes.
 */
async function assertAssetsOwnedBy(
	db: DbOrTx,
	ownerId: string | null,
	ids: Record<string, string | null | undefined>,
): Promise<void> {
	for (const [field, id] of Object.entries(ids)) {
		if (id === null || id === undefined) continue;
		const [row] = await db
			.select({ size: brandAssets.size })
			.from(brandAssets)
			.where(
				and(
					eq(brandAssets.id, id),
					ownerId === null
						? isNull(brandAssets.workspaceId)
						: eq(brandAssets.workspaceId, ownerId),
				),
			)
			.limit(1);
		if (!row) throw badAsset(field);
		if (row.size > maxBytesOf(field)) throw tooBigFor(field);
	}
}

async function bumpVersion(
	tx: Tx,
	settings: Map<string, string>,
): Promise<number> {
	const version = versionOf(settings) + 1;
	await tx
		.insert(instanceSettings)
		.values({ key: "theme_version", value: String(version) })
		.onConflictDoUpdate({
			target: instanceSettings.key,
			set: { value: String(version) },
		});
	return version;
}

/** Saves the appearance of the installation (administrators of the installation only). */
export async function updateInstanceAppearance(
	ctx: Ctx,
	actor: Actor,
	input: UpdateInstanceAppearanceInput,
): Promise<ThemeDTO> {
	const patch = parseInput(UpdateInstanceAppearanceInput, input);
	return runTx(ctx, async (tx) => {
		await assertCan(ctx, actor, "instance.manage", { type: "instance" }, tx);
		const settings = await readSettings(tx);
		const merged = { ...instanceFrom(ctx, settings), ...patch };
		await assertAssetsOwnedBy(tx, null, {
			logoLightId: patch.logoLightId,
			logoDarkId: patch.logoDarkId,
			faviconId: patch.faviconId,
			loginImageId: patch.loginImageId,
		});
		const { name, ...rest } = merged;
		const stored = StoredInstanceAppearance.parse(rest);
		for (const [key, value] of [
			["instance_name", name],
			["appearance", JSON.stringify(stored)],
		] as const)
			await tx
				.insert(instanceSettings)
				.values({ key, value })
				.onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
		installationNamed(ctx, tx, name);
		const version = await bumpVersion(tx, settings);
		const at = ctx.now();
		for (const workspaceId of await allWorkspaceIds(tx))
			announce(tx, { type: "theme", workspaceId, version, at });
		await recordAdminEvent(ctx, tx, actor, {
			kind: "appearance.changed",
			workspaceId: null,
			projectId: null,
			targetId: null,
			data: { fields: Object.keys(patch).sort().join(",") },
		});

		return buildTheme(version, null, merged, null);
	});
}

/** Saves the accent and logos of one workspace (its administrators only). */
export async function updateWorkspaceAppearance(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	input: UpdateWorkspaceAppearanceInput,
): Promise<ThemeDTO> {
	const patch = parseInput(UpdateWorkspaceAppearanceInput, input);
	return runTx(ctx, async (tx) => {
		await assertCan(
			ctx,
			actor,
			"workspace.manage",
			{ type: "workspace", workspaceId },
			tx,
		);
		const ws = await workspaceRow(tx, workspaceId);
		await assertAssetsOwnedBy(tx, workspaceId, {
			logoLightId: patch.logoLightId,
			logoDarkId: patch.logoDarkId,
		});
		const merged = WorkspaceAppearance.parse({
			...workspaceFrom(ctx, ws.appearance),
			...patch,
		});
		await tx
			.update(workspaces)
			.set({ appearance: JSON.stringify(merged) })
			.where(eq(workspaces.id, workspaceId));
		const settings = await readSettings(tx);
		const version = await bumpVersion(tx, settings);
		announce(tx, {
			type: "theme",
			workspaceId,
			version,
			at: ctx.now(),
		});
		await recordAdminEvent(ctx, tx, actor, {
			kind: "appearance.changed",
			workspaceId,
			projectId: null,
			targetId: workspaceId,
			data: { fields: Object.keys(patch).sort().join(",") },
		});

		return buildTheme(
			version,
			workspaceId,
			instanceFrom(ctx, settings),
			merged,
		);
	});
}

const unsupported = () =>
	new OcicatError(
		"validation",
		{
			es: "El logo debe ser PNG, JPEG o WebP",
			en: "The logo must be PNG, JPEG or WebP",
		},
		{
			field: "file",
			valid: [...BRAND_ASSET_TYPES],
		},
	);

/**
 * Stores a logo or favicon (`purpose` "logo", up to 512 KB) or the sign-in
 * image (`purpose` "login": the installation's only, up to 2 MB); any of them
 * at most 8000 × 8000 pixels by its header, which must be readable. The type
 * comes from the bytes; the file goes to the store before the transaction and
 * is removed again if the transaction fails. The purpose is not stored: saving
 * the appearance checks each field against the size of the image it points to.
 */
export async function addBrandAsset(
	ctx: Ctx,
	actor: Actor,
	owner: { workspaceId: string | null },
	data: Uint8Array,
	purpose: BrandAssetPurpose = "logo",
): Promise<BrandAssetDTO> {
	// Permission first: nothing is stored for someone who may not manage this.
	const assertOwner = (db: DbOrTx) =>
		owner.workspaceId === null
			? assertCan(ctx, actor, "instance.manage", { type: "instance" }, db)
			: assertCan(
					ctx,
					actor,
					"workspace.manage",
					{ type: "workspace", workspaceId: owner.workspaceId },
					db,
				);
	await assertOwner(ctx.db);
	if (!(BRAND_ASSET_PURPOSES as readonly string[]).includes(purpose))
		throw new OcicatError(
			"validation",
			{
				es: "Ese uso de la imagen no existe",
				en: "That image use does not exist",
			},
			{
				field: "purpose",
				valid: [...BRAND_ASSET_PURPOSES],
			},
		);
	const login = purpose === "login";
	if (login && owner.workspaceId !== null)
		throw new OcicatError(
			"validation",
			{
				es: "La imagen de inicio de sesión es solo de la instalación",
				en: "Only the installation has a sign-in image",
			},
			{ field: "purpose" },
		);
	if (data.byteLength === 0)
		throw new OcicatError(
			"validation",
			{ es: "El archivo está vacío", en: "The file is empty" },
			{
				field: "file",
			},
		);
	const max = login ? LOGIN_IMAGE_MAX_BYTES : BRAND_ASSET_MAX_BYTES;
	if (data.byteLength > max)
		throw new OcicatError(
			"validation",
			login
				? {
						es: "La imagen supera el máximo de 2 MB",
						en: "The image is over the 2 MB limit",
					}
				: {
						es: "El logo supera el máximo de 512 KB",
						en: "The logo is over the 512 KB limit",
					},
			{ field: "file", max },
		);
	const type = sniffImageType(data);
	if (type === null || !(BRAND_ASSET_TYPES as readonly string[]).includes(type))
		throw unsupported();
	// Every visitor's browser decodes it, also without a session (logos, favicon, sign-in image):
	// the header's size is capped, nothing is decoded here. A header this reader cannot read is
	// refused, since a decoder may be more lenient and draw it anyway.
	const size = imageSize(data);
	if (size === null)
		throw new OcicatError(
			"validation",
			{
				es: "No pudimos leer el tamaño de la imagen",
				en: "We could not read the size of the image",
			},
			{ field: "file" },
		);
	if (size.width > BRAND_IMAGE_MAX_SIDE || size.height > BRAND_IMAGE_MAX_SIDE)
		throw new OcicatError(
			"validation",
			{
				es: `La imagen supera el máximo de ${BRAND_IMAGE_MAX_SIDE} × ${BRAND_IMAGE_MAX_SIDE} píxeles`,
				en: `The image is over the ${BRAND_IMAGE_MAX_SIDE} × ${BRAND_IMAGE_MAX_SIDE} pixel limit`,
			},
			{
				field: "file",
				maxWidth: BRAND_IMAGE_MAX_SIDE,
				maxHeight: BRAND_IMAGE_MAX_SIDE,
			},
		);

	const row = {
		id: ctx.newId(),
		workspaceId: owner.workspaceId,
		storageKey: ctx.newId(),
		contentType: type,
		size: data.byteLength,
		createdBy: actor.kind === "user" ? actor.userId : null,
		createdAt: ctx.now(),
	} satisfies typeof brandAssets.$inferInsert;

	await ctx.files.put(row.storageKey, data);
	try {
		return await runTx(ctx, async (tx) => {
			await assertOwner(tx);
			if (owner.workspaceId !== null) await workspaceRow(tx, owner.workspaceId);
			await tx.insert(brandAssets).values(row);
			return {
				id: row.id,
				url: `/brand/${row.id}`,
				contentType: row.contentType,
				size: row.size,
			};
		});
	} catch (e) {
		await ctx.files
			.delete(row.storageKey)
			.catch((err: unknown) =>
				ctx.log.warn(
					`[ocicat] could not remove stored file ${row.storageKey}: ${err instanceof Error ? err.message : String(err)}`,
				),
			);
		throw e;
	}
}

/**
 * How the bytes of a stored file are read: straight from the store, or through a cache the
 * caller keeps (a file never changes under its storage key).
 */
export type LoadStoredBytes = (
	storageKey: string,
	read: () => Promise<Uint8Array | null>,
) => Promise<Uint8Array | null>;

/**
 * Public: the bytes of a logo, or null when it (or its file) is gone. The row is read on every
 * call, so an image removed (or purged) stops being served at once, whatever `load` keeps.
 */
export async function getBrandAsset(
	ctx: Pick<Ctx, "db" | "files">,
	id: string,
	load: LoadStoredBytes = (_key, read) => read(),
): Promise<{ contentType: string; data: Uint8Array } | null> {
	const [row] = await ctx.db
		.select()
		.from(brandAssets)
		.where(eq(brandAssets.id, id))
		.limit(1);
	if (!row) return null;
	const data = await load(row.storageKey, () => ctx.files.get(row.storageKey));
	return data ? { contentType: row.contentType, data } : null;
}
