// A small seed for the unit tests, made with core in Node: the same tables as
// the demo's real seed (scripts/build-seed.mjs), without the server build.
import {
	acceptInvitation,
	createAgent,
	createCycle,
	createInvitation,
	createProject,
	createTask,
	setup,
	updateProject,
} from "@ocicat/core";
import { createTestCtx, TEST_EPOCH } from "@ocicat/core/testing";
import { openDemoDb } from "./db";

export const ANA = { name: "Ana", email: "ana@example.com" };
export const BRUNO = { name: "Bruno", email: "bruno@example.com" };

export type TestSeed = {
	bytes: Uint8Array;
	builtAt: number;
	brunoId: string;
	projectId: string;
};

export async function makeTestSeed(): Promise<TestSeed> {
	const demo = await openDemoDb(new Uint8Array());
	const ctx = await createTestCtx({ db: demo.drizzle, dialect: "sqlite" });
	const { user, workspace } = await setup(ctx, {
		instanceName: "Demo",
		workspaceName: "Studio",
		name: ANA.name,
		email: ANA.email,
		password: "a demo password",
		locale: "en",
	});
	const ana = { kind: "user" as const, userId: user.id, via: "web" as const };
	const { url } = await createInvitation(ctx, ana, workspace.id, {
		email: BRUNO.email,
		role: "member",
		teamIds: [],
	});
	// A mailed invitation never hands its link back: it is in the mail.
	const link =
		url ??
		ctx.sent
			.find((m) => m.to === BRUNO.email)
			?.text.match(/\/invite\/\S+/)?.[0] ??
		"";
	const accepted = await acceptInvitation(
		ctx,
		null,
		link.split("/").pop() ?? "",
		{
			name: BRUNO.name,
			password: "a demo password",
			locale: "en",
		},
	);
	const project = await createProject(ctx, ana, workspace.id, {
		name: "Web",
		key: "WEB",
	});
	const session = { ...ana, sessionId: "test-seed" };
	await createAgent(ctx, session, {
		workspaceId: workspace.id,
		name: "Assistant",
		projectIds: [project.id],
	});
	await updateProject(ctx, ana, project.id, {
		cyclesEnabled: true,
		cycleWeeks: 2,
	});
	await createCycle(
		ctx,
		ana,
		project.id,
		{ startDate: "2025-12-29", endDate: "2026-01-11" },
		{ today: "2026-01-01" },
	);
	await createTask(ctx, ana, {
		projectId: project.id,
		title: "Launch page",
		dueDate: "2026-01-15",
	});
	const bytes = demo.exportBytes();
	demo.close();
	return {
		bytes,
		builtAt: TEST_EPOCH,
		brunoId: accepted.user.id,
		projectId: project.id,
	};
}
