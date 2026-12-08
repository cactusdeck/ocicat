import type { Text } from "@cactusdeck/pulso-shared";
import type { Actor } from "../ctx";
import {
	expectDefined,
	seedMembership,
	seedProject,
	seedSetup,
	seedUser,
} from "./fixtures";
import { createTestCtx } from "./harness";

export const as = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
});

export const rejection = (p: Promise<unknown>) =>
	p.then(
		() => null,
		(e: {
			code?: string;
			message?: string;
			text?: Text;
			details?: Record<string, unknown>;
		}) => e,
	);

/** A workspace with an admin (ana), a member (bob), a project `PUL` and its statuses. */
export async function setupTasks(
	opts: { visibility?: "workspace" | "restricted" } = {},
) {
	const ctx = await createTestCtx();
	const { user: ana, workspace } = await seedSetup(ctx);
	const bob = await seedUser(ctx, { name: "Bob" });
	await seedMembership(ctx, { workspaceId: workspace.id, userId: bob.id });
	const { project, statuses: sts } = await seedProject(ctx, {
		workspaceId: workspace.id,
		key: "PUL",
		visibility: opts.visibility ?? "workspace",
	});
	const status = (name: string) =>
		expectDefined(
			sts.find((s) => s.name === name),
			name,
		);
	return { ctx, ana, bob, ws: workspace, project, status };
}
