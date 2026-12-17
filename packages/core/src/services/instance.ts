import {
	API_VERSION,
	DEFAULT_APP_NAME,
	DEFAULT_LOCALE,
	DEFAULT_MCP_NAME,
	type InstanceDTO,
	OcicatError,
	type SetupInput,
	SetupInput as SetupInputSchema,
	slugify,
	type UserDTO,
	type WorkspaceDTO,
} from "@ocicat/shared";
import { eq } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { instanceSettings, memberships, users, workspaces } from "../db/schema";
import { runTx } from "../db/tx";
import { defaultInstallationName, installationNamed } from "../extensions";
import { createSession } from "./auth";
import { mailReady } from "./mail";
import { toUserDTO, toWorkspaceDTO } from "./mappers";
import { NEW_USER_NOTIFY_PREFS } from "./notifyPrefs";
import { parseInput } from "./validate";
import { FALLBACK_SLUG } from "./workspaces";

async function readSettings(ctx: Ctx) {
	const rows = await ctx.db.select().from(instanceSettings);
	return new Map(rows.map((r) => [r.key, r.value]));
}

export async function getInstance(ctx: Ctx): Promise<InstanceDTO> {
	const settings = await readSettings(ctx);
	return {
		name: settings.get("instance_name") ?? defaultInstallationName(ctx),
		setupDone: settings.get("setup_done") === "true",
		version: ctx.version,
		apiVersion: API_VERSION,
		auth: {
			password: true,
			google: ctx.providers.google,
			github: ctx.providers.github,
			methods: [],
		},
		// The HTTP layer knows the extension, the setup token and the time zone; core never does.
		extension: null,
		// Never the installation's name: renaming the app is the extension's to do.
		branding: {
			showPoweredBy: true,
			appName: DEFAULT_APP_NAME,
			mcpName: DEFAULT_MCP_NAME,
		},
		mail: await mailReady(ctx),
		setupTokenRequired: false,
		timeZone: "UTC",
	};
}

const INSTALLATION_ID = "installation_id";

/**
 * The random id of the installation this database belongs to, or `null` in a
 * database that has none yet. The server mirrors it in the data directory to
 * notice a data directory opened with another database.
 */
export async function installationId(
	ctx: Pick<Ctx, "db">,
): Promise<string | null> {
	const [row] = await ctx.db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, INSTALLATION_ID));
	return row?.value ?? null;
}

/** Whether anybody is in the database: false in a new database (before the initial setup). */
export async function hasPeople(ctx: Pick<Ctx, "db">): Promise<boolean> {
	const [row] = await ctx.db.select({ id: users.id }).from(users).limit(1);
	return row !== undefined;
}

/** Stores `id` as the installation id unless the database has one; returns the one it has. */
export async function claimInstallationId(
	ctx: Ctx,
	id: string,
): Promise<string> {
	return runTx(ctx, async (tx) => {
		await tx
			.insert(instanceSettings)
			.values({ key: INSTALLATION_ID, value: id })
			.onConflictDoNothing();
		const [row] = await tx
			.select({ value: instanceSettings.value })
			.from(instanceSettings)
			.where(eq(instanceSettings.key, INSTALLATION_ID));
		return row?.value ?? id;
	});
}

const alreadySetUp = () =>
	new OcicatError("conflict", {
		es: "Esta instalación ya está configurada",
		en: "This installation is already set up",
	});

export async function setup(
	ctx: Ctx,
	input: SetupInput,
): Promise<{ user: UserDTO; workspace: WorkspaceDTO; sessionToken: string }> {
	const data = parseInput(SetupInputSchema, input);
	const passwordHash = await ctx.hasher.hash(data.password);
	const slug = slugify(data.workspaceName);

	try {
		return await runTx(ctx, async (tx) => {
			// The primary key on `key` is the lock: only one caller can claim it.
			const claimed = await tx
				.insert(instanceSettings)
				.values({ key: "setup_done", value: "true" })
				.onConflictDoNothing()
				.returning();
			if (claimed.length === 0) throw alreadySetUp();

			const now = ctx.now();
			await tx
				.insert(instanceSettings)
				.values({ key: "instance_name", value: data.instanceName })
				.onConflictDoUpdate({
					target: instanceSettings.key,
					set: { value: data.instanceName },
				});
			installationNamed(ctx, tx, data.instanceName);

			const userRow = {
				id: ctx.newId(),
				kind: "person" as const,
				email: data.email,
				name: data.name,
				passwordHash,
				avatarUrl: null,
				locale: data.locale ?? DEFAULT_LOCALE,
				theme: "system",
				density: "comfortable",
				contentWidth: "contained",
				taskView: "drawer",
				isInstanceAdmin: true,
				createdAt: now,
				disabledAt: null,
				emailVerifiedAt: now,
				avatarColor: null,
				...NEW_USER_NOTIFY_PREFS,
			};
			await tx.insert(users).values(userRow);

			const workspaceRow = {
				id: ctx.newId(),
				slug:
					slug.length >= 2
						? slug
						: FALLBACK_SLUG[data.locale ?? DEFAULT_LOCALE],
				name: data.workspaceName,
				createdAt: now,
				mcpAllowDelete: false,
				appearance: null,
				tokenWriteGuard: null,
				tokenWriteGuardWho: null,
			};
			await tx.insert(workspaces).values(workspaceRow);
			await tx.insert(memberships).values({
				workspaceId: workspaceRow.id,
				userId: userRow.id,
				role: "admin",
				createdAt: now,
			});

			const sessionToken = await createSession(ctx, tx, userRow.id);
			return {
				user: toUserDTO(userRow),
				workspace: toWorkspaceDTO(workspaceRow),
				sessionToken,
			};
		});
	} catch (err) {
		if (err instanceof OcicatError) throw err;
		// A concurrent setup may surface as a driver error (busy/constraint);
		// if the installation is now configured, report that instead.
		if ((await getInstance(ctx)).setupDone) throw alreadySetUp();
		throw err;
	}
}
