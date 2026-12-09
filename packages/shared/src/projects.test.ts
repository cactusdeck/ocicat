import { describe, expect, it } from "vitest";
import { ColorName } from "./palette";
import { AdminUserDTO, SetInstanceAdminInput } from "./schemas/admin";
import { attachmentUrl } from "./schemas/attachment";
import { CreateLabelInput } from "./schemas/label";
import {
	CreateProjectInput,
	PROJECT_ICONS,
	SetProjectAccessInput,
	UpdateProjectInput,
} from "./schemas/project";
import {
	CreateStatusInput,
	DEFAULT_STATUSES,
	UpdateStatusInput,
} from "./schemas/status";

describe("projects", () => {
	it("applies defaults", () => {
		const p = CreateProjectInput.parse({ name: " Ocicat " });
		expect(p).toMatchObject({
			name: "Ocicat",
			color: "green",
			icon: "box",
			description: "",
			visibility: "workspace",
			teamIds: [],
			memberIds: [],
		});
		expect(PROJECT_ICONS).toHaveLength(16);
	});
	it("rejects colors outside the palette", () => {
		expect(ColorName.safeParse("#ff0000").success).toBe(false);
		expect(
			CreateProjectInput.safeParse({ name: "x", color: "lime" }).success,
		).toBe(false);
	});
	it("requires at least one field on update", () => {
		expect(UpdateProjectInput.safeParse({}).success).toBe(false);
		expect(UpdateProjectInput.safeParse({ key: "web" }).data).toEqual({
			key: "WEB",
		});
		expect(UpdateStatusInput.safeParse({}).success).toBe(false);
	});
	it("validates access input", () => {
		expect(
			SetProjectAccessInput.safeParse({
				visibility: "restricted",
				teamIds: [],
				memberIds: [],
			}).success,
		).toBe(true);
		expect(
			SetProjectAccessInput.safeParse({ visibility: "restricted" }).success,
		).toBe(false);
	});
	it("validates statuses and labels", () => {
		expect(
			CreateStatusInput.safeParse({ name: "x", category: "done", color: "red" })
				.success,
		).toBe(true);
		expect(
			CreateStatusInput.safeParse({ name: "x", category: "nope", color: "red" })
				.success,
		).toBe(false);
		expect(
			CreateLabelInput.safeParse({ name: "bug", color: "red" }).success,
		).toBe(true);
	});
	it("default statuses", () => {
		expect(DEFAULT_STATUSES.es[0]?.name).toBe("Por hacer");
		for (const loc of ["es", "en"] as const) {
			const list = DEFAULT_STATUSES[loc];
			expect(list).toHaveLength(5);
			expect(list.filter((s) => s.category === "done")).toHaveLength(1);
			expect(list.filter((s) => s.category === "canceled")).toHaveLength(1);
		}
	});
	it("admin and attachment helpers", () => {
		expect(
			SetInstanceAdminInput.safeParse({ isInstanceAdmin: true }).success,
		).toBe(true);
		expect(AdminUserDTO.shape.workspaceCount).toBeDefined();
		expect(attachmentUrl("a1")).toBe("/api/v1/attachments/a1/content");
	});
});
