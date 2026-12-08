import { describe, expect, it } from "vitest";
import type { Actor, Ctx, Policy } from "../ctx";
import { projectMembers } from "../db/schema";
import { seedMembership, seedUser } from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { createProject, getProject, setProjectArchived } from "./projects";

const ALL = { comment: true, write: true, manage: true };
const GUEST = { comment: true, write: false, manage: false };

/** Bob is a member, Gus a guest with a direct grant on the project. */
async function world() {
	const w = await setupTasks();
	const guest = await seedUser(w.ctx, { name: "Gus" });
	await seedMembership(w.ctx, {
		workspaceId: w.ws.id,
		userId: guest.id,
		role: "guest",
	});
	await w.ctx.db
		.insert(projectMembers)
		.values({ projectId: w.project.id, userId: guest.id, createdAt: 0 });
	const rightsOf = (ctx: Ctx, actor: Actor) =>
		getProject(ctx, actor, w.ws.id, w.project.id).then((d) => d.rights);
	return { ...w, guest, rightsOf };
}

describe("ProjectDetailDTO.rights: what the viewer may do in the project", () => {
	it("a member with access may comment, write and manage", async () => {
		const w = await world();
		expect(await w.rightsOf(w.ctx, as(w.bob.id))).toEqual(ALL);
		expect(await w.rightsOf(w.ctx, as(w.ana.id))).toEqual(ALL);
	});

	it("a guest with access may only comment", async () => {
		const w = await world();
		expect(await w.rightsOf(w.ctx, as(w.guest.id))).toEqual(GUEST);
	});

	it("follows a policy: one that refuses project.write leaves comment and manage", async () => {
		const w = await world();
		const refusing: Policy = async ({ actor, action }, next) =>
			actor.kind === "user" &&
			actor.userId === w.bob.id &&
			action === "project.write"
				? false
				: next();
		const ctx: Ctx = { ...w.ctx, policies: [refusing] };
		expect(await w.rightsOf(ctx, as(w.bob.id))).toEqual({
			comment: true,
			write: false,
			manage: true,
		});
		// Nobody else is touched.
		expect(await w.rightsOf(ctx, as(w.ana.id))).toEqual(ALL);
	});

	it("an archived project still says what the person may do (the page adds the archive)", async () => {
		const w = await world();
		await setProjectArchived(w.ctx, as(w.ana.id), w.project.id, true);
		expect(await w.rightsOf(w.ctx, as(w.bob.id))).toEqual(ALL);
	});

	it("a new project tells its creator, through the same rules", async () => {
		const w = await world();
		const created = await createProject(w.ctx, as(w.bob.id), w.ws.id, {
			name: "Nuevo",
		});
		expect(created.rights).toEqual(ALL);
		const refusing: Policy = async ({ action }, next) =>
			action === "project.manage" ? false : next();
		const other = await createProject(
			{ ...w.ctx, policies: [refusing] },
			as(w.bob.id),
			w.ws.id,
			{ name: "Other" },
		);
		expect(other.rights).toEqual({ comment: true, write: true, manage: false });
	});
});
