import {
	type InstanceDTO,
	PulsoError,
	type SetupInput,
	SetupInput as SetupInputSchema,
	slugify,
	type UserDTO,
	type WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import type { Ctx } from "../ctx";
import { instanceSettings, memberships, users, workspaces } from "../db/schema";
import { createSession } from "./auth";
import { toUserDTO, toWorkspaceDTO } from "./mappers";
import { parseInput } from "./validate";

const DEFAULT_NAME = "Pulso";

async function readSettings(ctx: Ctx) {
	const rows = await ctx.db.select().from(instanceSettings);
	return new Map(rows.map((r) => [r.key, r.value]));
}

export async function getInstance(ctx: Ctx): Promise<InstanceDTO> {
	const settings = await readSettings(ctx);
	return {
		name: settings.get("instance_name") ?? DEFAULT_NAME,
		setupDone: settings.get("setup_done") === "true",
		version: ctx.version,
		apiVersion: 1,
		auth: {
			password: true,
			google: ctx.providers.google,
			github: ctx.providers.github,
		},
		mail: ctx.mailer !== null,
	};
}

const alreadySetUp = () =>
	new PulsoError("conflict", "Esta instalación ya está configurada");

// Single-connection drivers (in-memory libSQL) reject a second transaction
// opened while another is active with a raw driver error. Queue in-process
// setups per database so the loser reaches the claim below and gets a proper
// conflict. Across processes the primary key on `setup_done` is the guard.
const setupQueues = new WeakMap<object, Promise<unknown>>();

export function setup(
	ctx: Ctx,
	input: SetupInput,
): Promise<{ user: UserDTO; workspace: WorkspaceDTO; sessionToken: string }> {
	const previous = setupQueues.get(ctx.db) ?? Promise.resolve();
	const run = previous.then(() => runSetup(ctx, input));
	setupQueues.set(
		ctx.db,
		run.catch(() => undefined),
	);
	return run;
}

async function runSetup(
	ctx: Ctx,
	input: SetupInput,
): Promise<{ user: UserDTO; workspace: WorkspaceDTO; sessionToken: string }> {
	const data = parseInput(SetupInputSchema, input);
	const passwordHash = await ctx.hasher.hash(data.password);
	const slug = slugify(data.workspaceName);

	try {
		return await ctx.db.transaction(async (tx) => {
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

			const userRow = {
				id: ctx.newId(),
				kind: "person" as const,
				email: data.email,
				name: data.name,
				passwordHash,
				avatarUrl: null,
				locale: "es",
				theme: "system",
				isInstanceAdmin: true,
				createdAt: now,
				disabledAt: null,
			};
			await tx.insert(users).values(userRow);

			const workspaceRow = {
				id: ctx.newId(),
				slug: slug.length >= 2 ? slug : "equipo",
				name: data.workspaceName,
				createdAt: now,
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
		if (err instanceof PulsoError) throw err;
		// A concurrent setup may surface as a driver error (busy/constraint);
		// if the installation is now configured, report that instead.
		if ((await getInstance(ctx)).setupDone) throw alreadySetUp();
		throw err;
	}
}
