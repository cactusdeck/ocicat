import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	customFieldOptions,
	customFields,
	projectMembers,
	taskFieldValues,
} from "../db/schema";
import { seedMembership, seedUser } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	countFieldUsage,
	createCustomField,
	deleteCustomField,
	listCustomFields,
	moveCustomField,
	updateCustomField,
} from "./customFields";
import { createTask } from "./tasks";

async function setup() {
	const s = await setupTasks();
	// A guest with a grant on the project: can read, cannot manage.
	const guest = await seedUser(s.ctx, { name: "Gus" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guest.id,
		role: "guest",
	});
	await s.ctx.db
		.insert(projectMembers)
		.values({ projectId: s.project.id, userId: guest.id, createdAt: 1 });
	return { ...s, admin: as(s.ana.id), member: as(guest.id) };
}

const liveOps = (s: Awaited<ReturnType<typeof setup>>) =>
	s.ctx.published
		.map((p) => p.event)
		.filter((e) => e.type === "project")
		.map((e) => (e.type === "project" ? e.op : ""));

describe("custom field definitions", () => {
	it("creates, lists in order, renames, moves and announces", async () => {
		const s = await setup();
		const a = await createCustomField(s.ctx, s.admin, s.project.id, {
			name: "Client",
			kind: "text",
		});
		const b = await createCustomField(s.ctx, s.admin, s.project.id, {
			name: "Phase",
			kind: "select",
			options: [{ name: "Alpha", color: "red" }, { name: "Beta" }],
		});
		expect(b.options.map((o) => [o.name, o.color])).toEqual([
			["Alpha", "red"],
			["Beta", "gray"],
		]);
		expect(a.options).toEqual([]);
		const moved = await moveCustomField(s.ctx, s.admin, b.id, {
			afterFieldId: null,
		});
		expect(moved.position < a.position).toBe(true);
		const renamed = await updateCustomField(s.ctx, s.admin, a.id, {
			name: "Company",
		});
		expect(renamed.name).toBe("Company");
		expect(
			(await listCustomFields(s.ctx, s.member, s.project.id)).map(
				(f) => f.name,
			),
		).toEqual(["Phase", "Company"]);
		expect(liveOps(s)).toEqual(["fields", "fields", "fields", "fields"]);
	});

	it("needs project.manage to define; hidden projects are not_found", async () => {
		const s = await setup();
		const input = { name: "X", kind: "text" as const };
		expect(
			(await rejection(createCustomField(s.ctx, s.member, s.project.id, input)))
				?.code,
		).toBe("forbidden");
		const outsider = as((await seedUser(s.ctx, { name: "Zed" })).id);
		expect(
			(await rejection(createCustomField(s.ctx, outsider, s.project.id, input)))
				?.code,
		).toBe("not_found");
		expect(
			(await rejection(listCustomFields(s.ctx, outsider, s.project.id)))?.code,
		).toBe("not_found");
		const f = await createCustomField(s.ctx, s.admin, s.project.id, input);
		expect(
			(await rejection(updateCustomField(s.ctx, s.member, f.id, { name: "Y" })))
				?.code,
		).toBe("forbidden");
		expect(
			(await rejection(deleteCustomField(s.ctx, s.member, f.id)))?.code,
		).toBe("forbidden");
		expect(
			(await rejection(deleteCustomField(s.ctx, outsider, f.id)))?.code,
		).toBe("not_found");
	});

	it("rejects duplicate names without case or accents, and caps at 20 fields", async () => {
		const s = await setup();
		await createCustomField(s.ctx, s.admin, s.project.id, {
			name: "Cliente",
			kind: "text",
		});
		for (const name of ["cliente", "Clíente", " CLIENTE "])
			expect(
				(
					await rejection(
						createCustomField(s.ctx, s.admin, s.project.id, {
							name,
							kind: "number",
						}),
					)
				)?.code,
			).toBe("conflict");
		for (let i = 1; i < 20; i++)
			await createCustomField(s.ctx, s.admin, s.project.id, {
				name: `F${i}`,
				kind: "text",
			});
		const over = await rejection(
			createCustomField(s.ctx, s.admin, s.project.id, {
				name: "One more",
				kind: "text",
			}),
		);
		expect(over?.code).toBe("validation");
		expect(over?.details?.limit).toBe(20);
	});

	it("caps options at 50 and rejects options on other kinds or repeated names", async () => {
		const s = await setup();
		const f = await createCustomField(s.ctx, s.admin, s.project.id, {
			name: "Phase",
			kind: "select",
			options: Array.from({ length: 50 }, (_, i) => ({ name: `O${i}` })),
		});
		expect(f.options).toHaveLength(50);
		expect(
			(
				await rejection(
					updateCustomField(s.ctx, s.admin, f.id, {
						addOptions: [{ name: "Extra" }],
					}),
				)
			)?.code,
		).toBe("validation");
		const small = await createCustomField(s.ctx, s.admin, s.project.id, {
			name: "Chico",
			kind: "select",
			options: [{ name: "One" }],
		});
		expect(
			(
				await rejection(
					updateCustomField(s.ctx, s.admin, small.id, {
						addOptions: [{ name: "one" }],
					}),
				)
			)?.code,
		).toBe("conflict");
		expect(
			(
				await rejection(
					createCustomField(s.ctx, s.admin, s.project.id, {
						name: "Text",
						kind: "text",
						options: [{ name: "a" }],
					}),
				)
			)?.code,
		).toBe("validation");
		const t = await createCustomField(s.ctx, s.admin, s.project.id, {
			name: "T2",
			kind: "text",
		});
		expect(
			(
				await rejection(
					updateCustomField(s.ctx, s.admin, t.id, {
						addOptions: [{ name: "a" }],
					}),
				)
			)?.code,
		).toBe("validation");
	});

	it("never changes the kind: the input has no such key", async () => {
		const s = await setup();
		const f = await createCustomField(s.ctx, s.admin, s.project.id, {
			name: "Client",
			kind: "text",
		});
		const out = await rejection(
			updateCustomField(s.ctx, s.admin, f.id, {
				kind: "number",
			} as never),
		);
		expect(out?.code).toBe("validation"); // nothing to update
		const [row] = await s.ctx.db
			.select()
			.from(customFields)
			.where(eq(customFields.id, f.id));
		expect(row?.kind).toBe("text");
	});

	it("edits options and counts usage before deleting an option or the field", async () => {
		const s = await setup();
		const f = await createCustomField(s.ctx, s.admin, s.project.id, {
			name: "Phase",
			kind: "select",
			options: [{ name: "Alpha" }, { name: "Beta" }],
		});
		const [alfa, beta] = f.options;
		if (!alfa || !beta) throw new Error("options");
		for (const [title, opt] of [
			["a", alfa],
			["b", alfa],
			["c", beta],
		] as const)
			await createTask(s.ctx, s.admin, {
				projectId: s.project.id,
				title,
				fields: { [f.id]: opt.id },
			});
		expect(await countFieldUsage(s.ctx, s.admin, f.id)).toBe(3);
		expect(await countFieldUsage(s.ctx, s.admin, f.id, alfa.id)).toBe(2);
		const renamed = await updateCustomField(s.ctx, s.admin, f.id, {
			updateOptions: [{ id: beta.id, name: "Gamma", color: "blue" }],
		});
		expect(renamed.options.find((o) => o.id === beta.id)).toMatchObject({
			name: "Gamma",
			color: "blue",
		});
		await updateCustomField(s.ctx, s.admin, f.id, {
			removeOptionIds: [alfa.id],
		});
		expect(await countFieldUsage(s.ctx, s.admin, f.id)).toBe(1);
		expect(
			await s.ctx.db
				.select()
				.from(customFieldOptions)
				.where(eq(customFieldOptions.fieldId, f.id)),
		).toHaveLength(1);
		await deleteCustomField(s.ctx, s.admin, f.id);
		expect(await s.ctx.db.select().from(taskFieldValues)).toHaveLength(0);
		expect(await s.ctx.db.select().from(customFields)).toHaveLength(0);
		expect(liveOps(s).at(-1)).toBe("fields");
		expect((await rejection(countFieldUsage(s.ctx, s.admin, f.id)))?.code).toBe(
			"not_found",
		);
	});
});
