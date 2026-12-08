import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { projects } from "../db/schema";
import { seedMembership, seedProject, seedUser } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createCustomField, deleteCustomField } from "./customFields";
import { countTasks, searchTasks } from "./taskSearch";
import { createTask } from "./tasks";

async function setup() {
	const s = await setupTasks();
	const admin = as(s.ana.id);
	const select = await createCustomField(s.ctx, admin, s.project.id, {
		name: "Phase",
		kind: "select",
		options: [{ name: "Alpha" }, { name: "Beta" }],
	});
	const person = await createCustomField(s.ctx, admin, s.project.id, {
		name: "Revisor",
		kind: "person",
	});
	const text = await createCustomField(s.ctx, admin, s.project.id, {
		name: "Client",
		kind: "text",
	});
	const [alfa, beta] = select.options.map((o) => o.id);
	const mk = (title: string, fields: Record<string, string | null>) =>
		createTask(s.ctx, admin, { projectId: s.project.id, title, fields });
	await mk("A1", { [select.id]: alfa ?? "", [person.id]: s.bob.id });
	await mk("B1", { [select.id]: beta ?? "" });
	await mk("N1", {});
	const find = async (
		filter: Parameters<typeof searchTasks>[2]["filter"],
		projectId: string | null = s.project.id,
	) =>
		searchTasks(s.ctx, admin, {
			workspaceId: s.ws.id,
			...(projectId ? { projectId } : {}),
			filter,
			sort: { field: "number", dir: "asc" },
			today: "2026-06-15",
			limit: 50,
		});
	const titles = (r: { items: { title: string }[] }) =>
		r.items.map((t) => t.title);
	return { ...s, admin, select, person, text, alfa, beta, find, titles };
}

describe("cf: filters", () => {
	it("is, is_not (keeps tasks without value) and none on a select field", async () => {
		const s = await setup();
		const f = `cf:${s.select.id}`;
		expect(
			s.titles(
				await s.find({
					conditions: [{ field: f, op: "is", values: [s.alfa ?? ""] }],
				}),
			),
		).toEqual(["A1"]);
		expect(
			s.titles(
				await s.find({
					conditions: [{ field: f, op: "is_not", values: [s.alfa ?? ""] }],
				}),
			),
		).toEqual(["B1", "N1"]);
		expect(
			s.titles(
				await s.find({
					conditions: [{ field: f, op: "is", values: ["none"] }],
				}),
			),
		).toEqual(["N1"]);
		expect(
			s.titles(
				await s.find({
					conditions: [
						{ field: f, op: "is", values: [s.alfa ?? "", s.beta ?? ""] },
					],
				}),
			),
		).toEqual(["A1", "B1"]);
	});

	it("filters a person field, including me and none", async () => {
		const s = await setup();
		const f = `cf:${s.person.id}`;
		expect(
			s.titles(
				await s.find({
					conditions: [{ field: f, op: "is", values: [s.bob.id] }],
				}),
			),
		).toEqual(["A1"]);
		expect(
			s.titles(
				await s.find({
					conditions: [{ field: f, op: "is", values: ["none"] }],
				}),
			),
		).toEqual(["B1", "N1"]);
		const counted = await countTasks(s.ctx, s.admin, {
			workspaceId: s.ws.id,
			projectId: s.project.id,
			filter: { conditions: [{ field: f, op: "is", values: [s.bob.id] }] },
			today: "2026-06-15",
			groupBy: "status",
		});
		expect(counted.total).toBe(1);
	});

	it("combines with fixed fields and matches nothing for unknown option ids", async () => {
		const s = await setup();
		const r = await s.find({
			conditions: [
				{ field: `cf:${s.select.id}`, op: "is", values: ["nope"] },
				{ field: "priority", op: "is", values: ["none"] },
			],
		});
		expect(r.items).toEqual([]);
	});

	it("rejects text fields and fields of another project", async () => {
		const s = await setup();
		const e = await rejection(
			s.find({
				conditions: [{ field: `cf:${s.text.id}`, op: "is", values: ["x"] }],
			}),
		);
		expect(e?.code).toBe("validation");
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const foreign = await createCustomField(s.ctx, s.admin, other.project.id, {
			name: "Alien",
			kind: "select",
			options: [{ name: "Z" }],
		});
		const e2 = await rejection(
			s.find({
				conditions: [{ field: `cf:${foreign.id}`, op: "is", values: ["none"] }],
			}),
		);
		expect(e2?.code).toBe("validation");
		expect(e2?.details?.field).toBe(`cf:${foreign.id}`);
	});

	it("in a multi-project search it only matches tasks of the field's project", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		await createTask(s.ctx, s.admin, {
			projectId: other.project.id,
			title: "O1",
		});
		const f = `cf:${s.select.id}`;
		const is = await s.find(
			{ conditions: [{ field: f, op: "is", values: ["none"] }] },
			null,
		);
		expect(s.titles(is)).toEqual(["N1"]);
		const isNot = await s.find(
			{ conditions: [{ field: f, op: "is_not", values: [s.alfa ?? ""] }] },
			null,
		);
		expect(s.titles(isNot).sort()).toEqual(["B1", "N1", "O1"]);
	});

	it("ignores a deleted field and says so in ignoredConditions", async () => {
		const s = await setup();
		const f = `cf:${s.select.id}`;
		await deleteCustomField(s.ctx, s.admin, s.select.id);
		const r = await s.find({
			conditions: [
				{ field: f, op: "is", values: [s.alfa ?? ""] },
				{ field: "priority", op: "is", values: ["none"] },
			],
		});
		expect(s.titles(r)).toEqual(["A1", "B1", "N1"]);
		expect(r.ignoredConditions).toEqual([f]);
		const clean = await s.find({ conditions: [] });
		expect(clean.ignoredConditions).toBeUndefined();
	});

	it("ignores a field of an archived project in the workspace search, like a deleted one", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const archived = await createCustomField(s.ctx, s.admin, other.project.id, {
			name: "Old phase",
			kind: "select",
			options: [{ name: "Z" }],
		});
		await s.ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, other.project.id));
		const f = `cf:${archived.id}`;
		const r = await s.find(
			{ conditions: [{ field: f, op: "is", values: ["none"] }] },
			null,
		);
		expect(s.titles(r)).toEqual(["A1", "B1", "N1"]);
		expect(r.ignoredConditions).toEqual([f]);
	});

	it("parses cf: in the schema and rejects a bare prefix", async () => {
		const s = await setup();
		const e = await rejection(
			s.find({ conditions: [{ field: "cf:", op: "is", values: ["x"] }] }),
		);
		expect(e?.code).toBe("validation");
	});

	it("a field of a project the viewer cannot read answers like an id that does not exist", async () => {
		const w = await setupTasks({ visibility: "restricted" });
		const admin = as(w.ana.id);
		const field = await createCustomField(w.ctx, admin, w.project.id, {
			name: "Phase",
			kind: "select",
			options: [{ name: "Alpha" }],
		});
		const guest = await seedUser(w.ctx, { name: "Gus" });
		await seedMembership(w.ctx, {
			workspaceId: w.ws.id,
			userId: guest.id,
			role: "guest",
		});
		// A readable project, so the workspace search has a scope to run in.
		const open = await seedProject(w.ctx, { workspaceId: w.ws.id, key: "OPN" });
		await createTask(w.ctx, admin, { projectId: open.project.id, title: "O" });
		const search = (who: string, id: string, projectId?: string) =>
			searchTasks(w.ctx, as(who), {
				workspaceId: w.ws.id,
				...(projectId ? { projectId } : {}),
				filter: {
					conditions: [{ field: `cf:${id}`, op: "is", values: ["none"] }],
				},
				sort: { field: "number", dir: "asc" },
				today: "2026-06-15",
				limit: 50,
			});
		for (const who of [w.bob.id, guest.id]) {
			const real = await search(who, field.id);
			const fake = await search(who, "no-such-field");
			const same = (r: unknown, id: string) =>
				JSON.parse(JSON.stringify(r).replaceAll(id, "ID"));
			expect(same(real, field.id)).toEqual(same(fake, "no-such-field"));
		}
		const seen = await search(w.bob.id, field.id);
		expect(seen.ignoredConditions).toEqual([`cf:${field.id}`]);
		// The same project asked for directly stays not_found, as for any field-less search.
		expect(
			(await rejection(search(w.bob.id, field.id, w.project.id)))?.code,
		).toBe("not_found");
	});
});
