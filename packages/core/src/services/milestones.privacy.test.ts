import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { projectMembers } from "../db/schema";
import {
	makeView,
	seedMembership,
	seedProject,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createMilestone, listMilestones } from "./milestones";
import { createAudience } from "./realtime";
import { listViews } from "./views";

async function world() {
	const s = await setupTasks();
	const guestUser = await seedUser(s.ctx);
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guestUser.id,
		role: "guest",
	});
	await s.ctx.db
		.insert(projectMembers)
		.values({ projectId: s.project.id, userId: guestUser.id, createdAt: 1 });
	return { ...s, guestUser };
}

describe("the milestones live event", () => {
	it("reaches a member and an admin, never a guest or a stranger", async () => {
		const w = await world();
		const stranger = await seedUser(w.ctx);
		const aud = createAudience(w.ctx);
		const event: LiveEvent = {
			type: "milestones",
			workspaceId: w.ws.id,
			projectId: null,
			actorId: w.ana.id,
			at: 1,
		};
		expect(await aud.canReceive(w.bob.id, event)).toBe(true);
		expect(await aud.canReceive(w.ana.id, event)).toBe(true);
		expect(await aud.canReceive(w.guestUser.id, event)).toBe(false);
		expect(await aud.canReceive(stranger.id, event)).toBe(false);
	});
});

describe("shared views and milestones", () => {
	it("strips milestone filters and grouping for a guest, keeps them for a member", async () => {
		const w = await world();
		const config = {
			layout: "list",
			filter: {
				conditions: [
					{ field: "milestone", op: "is", values: ["m1"] },
					{ field: "priority", op: "is", values: ["high"] },
				],
			},
			sort: { field: "rank", dir: "asc" },
			groupBy: "milestone",
		};
		await makeView(w.ctx, {
			workspaceId: w.ws.id,
			projectId: w.project.id,
			ownerId: w.bob.id,
			shared: true,
			name: "With a milestone",
			config: JSON.stringify(config),
		});
		const scope = { workspaceId: w.ws.id, projectId: w.project.id };
		const [forGuest] = await listViews(w.ctx, as(w.guestUser.id), scope);
		expect(forGuest?.config.groupBy).toBe("none");
		expect(forGuest?.config.filter.conditions.map((c) => c.field)).toEqual([
			"priority",
		]);
		expect(JSON.stringify(forGuest)).not.toContain("m1");
		const [forMember] = await listViews(w.ctx, as(w.bob.id), scope);
		expect(forMember?.config.groupBy).toBe("milestone");
		expect(forMember?.config.filter.conditions).toHaveLength(2);
	});
});

describe("workspace lookups for milestones do not reveal slugs", () => {
	it("answers a stranger and a foreign token the same for a real and an invented slug", async () => {
		const w = await world();
		const other = await seedWorkspace(w.ctx);
		await seedProject(w.ctx, { workspaceId: other.id, key: "OTR" });
		const stranger = as((await seedUser(w.ctx)).id);
		await seedMembership(w.ctx, {
			workspaceId: other.id,
			userId: w.ana.id,
			role: "admin",
		});
		const foreignToken = {
			...as(w.ana.id),
			via: "api" as const,
			token: {
				id: "t9",
				workspaceId: other.id,
				scope: "write" as const,
				projectIds: null,
				clientName: null,
			},
		};
		for (const who of [stranger, foreignToken]) {
			const results = await Promise.all(
				[w.ws.slug, "no-such-slug"].flatMap((ref) => [
					rejection(listMilestones(w.ctx, who, ref, {})),
					rejection(createMilestone(w.ctx, who, ref, { name: "X" })),
				]),
			);
			expect(new Set(results.map((e) => e?.code))).toEqual(
				new Set(["not_found"]),
			);
			expect(new Set(results.map((e) => e?.message)).size).toBe(1);
		}
	});
});
