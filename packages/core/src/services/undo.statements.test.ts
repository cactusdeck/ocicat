import { generateNKeysBetween } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { tasks } from "../db/schema";
import { expectDefined } from "../testing/fixtures";
import { txStatements } from "../testing/queryCount";
import { setupTasks } from "../testing/taskFixtures";
import { updateTasks } from "./tasks";
import { undoSession } from "./undo";

// Undoing an agent's session runs in the writer's transaction: on a real
// PostgreSQL each statement is a round trip while everyone else waits.

const agentOf = (userId: string, workspaceId: string): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	agentSessionId: "S1",
	token: {
		id: "tok-1",
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: "Claude",
		name: "portátil",
	},
});

/** Bob's agent (a member, not an admin) closes `n` tasks and raises their priority; then undoes it all. */
async function undoStatements(n: number): Promise<string[]> {
	const s = await setupTasks();
	const agent = agentOf(s.bob.id, s.ws.id);
	const ranks = generateNKeysBetween(null, null, n);
	await s.ctx.db.insert(tasks).values(
		Array.from({ length: n }, (_, i) => ({
			id: `u-${i}`,
			projectId: s.project.id,
			number: i + 1,
			title: `Tarea ${i}`,
			searchText: `tarea ${i}`,
			statusId: s.status("Por hacer").id,
			priority: "none",
			rank: expectDefined(ranks[i]),
			createdBy: s.ana.id,
			createdAt: 1,
			updatedAt: 1,
		})),
	);
	const ids = Array.from({ length: n }, (_, i) => `u-${i}`);
	await updateTasks(s.ctx, agent, ids, { statusId: s.status("Hecho").id });
	await updateTasks(s.ctx, agent, ids, { priority: "high" });
	let undone = 0;
	const sqls = await txStatements(s.ctx, async () => {
		undone = (await undoSession(s.ctx, agent, "S1")).undone;
	});
	expect(undone).toBe(2 * n);
	return sqls;
}

const ACCESS =
	/"is_instance_admin"|from "memberships"|from "projects"|from "project_members"|from "project_teams"/;

describe("undoSession: statements", () => {
	it("checks the actor's access once for the session, not per event", async () => {
		const five = await undoStatements(5);
		const ten = await undoStatements(10);
		const access = (sqls: string[]) =>
			sqls.filter((q) => ACCESS.test(q)).length;
		expect(access(ten)).toBe(access(five));
	});
});
