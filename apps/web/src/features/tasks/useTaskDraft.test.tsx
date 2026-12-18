import type { ProjectDetailDTO, TemplateDTO } from "@ocicat/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { useCustomFields } from "../../api/customFields";
import { Providers } from "../../app/providers";
import { activateLocale } from "../../i18n";
import {
	makeField,
	makeProject,
	makeStatus,
	makeStatuses,
	makeTask,
} from "../../testing/fixtures";
import { installFakeApi } from "../../testing/server";
import { useTaskDraft } from "./useTaskDraft";

const wrapper = ({ children }: { children: ReactNode }) => (
	<Providers>{children}</Providers>
);

const project = (over: Partial<ProjectDetailDTO> = {}): ProjectDetailDTO => ({
	...makeProject(),
	statuses: makeStatuses("p1"),
	cyclesEnabled: false,
	cycleWeeks: 2,
	background: null,
	following: false,
	canShare: false,
	...over,
});

const template = (over: Partial<TemplateDTO["body"]> = {}): TemplateDTO => ({
	id: "tp1",
	projectId: "p1",
	name: "Bug report",
	body: {
		type: "bug",
		title: "Error: ",
		description: "Steps",
		priority: "high",
		labelIds: [],
		assigneeIds: ["u1"],
		estimate: 3,
		fields: {},
		subtasks: [],
		...over,
	},
	dropped: [],
	createdBy: "u1",
	updatedAt: 0,
});

const posted = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "POST" && c.path === "/tasks");

beforeAll(() => activateLocale("es"));

describe("useTaskDraft", () => {
	it("starts in the first unstarted status", () => {
		installFakeApi();
		const statuses = [
			makeStatus({ id: "b", category: "started", position: "a0" }),
			makeStatus({ id: "u2", category: "unstarted", position: "a2" }),
			makeStatus({ id: "u1", category: "unstarted", position: "a1" }),
		];
		const { result } = renderHook(() => useTaskDraft(project({ statuses })), {
			wrapper,
		});
		expect(result.current.values.statusId).toBe("u1");
	});

	it("sends dates, estimate, epic, parent and the main assignee", async () => {
		const db = installFakeApi({
			tasks: [
				makeTask({ id: "e1", number: 1, type: "epic", title: "Epic" }),
				makeTask({ id: "t2", number: 2, title: "Parent" }),
			],
		});
		const { result } = renderHook(() => useTaskDraft(project()), { wrapper });
		act(() =>
			result.current.set({
				title: " Ship it ",
				assigneeIds: ["u1", "u2"],
				primaryAssigneeId: "u2",
				estimate: 5,
				startDate: "2026-12-01",
				dueDate: "2026-12-10",
				epicId: "e1",
				parentId: "t2",
			}),
		);
		let created: unknown;
		await act(async () => {
			created = await result.current.submit();
		});
		expect(created).toMatchObject({ title: "Ship it" });
		expect(posted(db)[0]?.body).toEqual({
			projectId: "p1",
			title: "Ship it",
			description: "",
			statusId: "p1-s1",
			priority: "none",
			type: "task",
			assigneeIds: ["u1", "u2"],
			labelIds: [],
			primaryAssigneeId: "u2",
			estimate: 5,
			startDate: "2026-12-01",
			dueDate: "2026-12-10",
			epicId: "e1",
			parentId: "t2",
		});
	});

	it("a due date before the start is refused before sending", async () => {
		const db = installFakeApi();
		const { result } = renderHook(() => useTaskDraft(project()), { wrapper });
		act(() =>
			result.current.set({
				title: "Dates",
				startDate: "2026-12-10",
				dueDate: "2026-12-01",
			}),
		);
		let created: unknown;
		await act(async () => {
			created = await result.current.submit();
		});
		expect(created).toBeNull();
		expect(result.current.errors.fieldErrors.dueDate).toBe(
			"La fecha límite no puede ser anterior al inicio",
		);
		expect(posted(db)).toEqual([]);
	});

	it("unassigning the main assignee clears it", () => {
		installFakeApi();
		const { result } = renderHook(() => useTaskDraft(project()), { wrapper });
		act(() =>
			result.current.set({
				assigneeIds: ["u1", "u2"],
				primaryAssigneeId: "u1",
			}),
		);
		act(() => result.current.set({ assigneeIds: ["u2"] }));
		expect(result.current.values.primaryAssigneeId).toBeNull();
		act(() => result.current.set({ primaryAssigneeId: "u2" }));
		expect(result.current.values.primaryAssigneeId).toBe("u2");
	});

	it("a template fills the values and the form is not dirty; a change makes it dirty", () => {
		installFakeApi();
		const { result } = renderHook(() => useTaskDraft(project()), { wrapper });
		expect(result.current.dirty).toBe(false);
		act(() => result.current.set({ startDate: "2026-12-01", cycleId: "c1" }));
		// Dates, cycle, milestone, epic and parent are the person's, never the template's.
		expect(result.current.dirty).toBe(false);
		act(() => result.current.applyTemplate(template()));
		expect(result.current.values).toMatchObject({
			title: "Error: ",
			description: "Steps",
			priority: "high",
			type: "bug",
			assigneeIds: ["u1"],
			estimate: 3,
			startDate: "2026-12-01",
		});
		expect(result.current.template?.id).toBe("tp1");
		expect(result.current.dirty).toBe(false);
		act(() => result.current.set({ title: "Error: boom" }));
		expect(result.current.dirty).toBe(true);
	});

	it("custom fields deleted meanwhile are not sent", async () => {
		const db = installFakeApi({ customFields: [makeField({ id: "f1" })] });
		const { result } = renderHook(
			() => ({ draft: useTaskDraft(project()), fields: useCustomFields("p1") }),
			{ wrapper },
		);
		act(() =>
			result.current.draft.set({
				title: "Fields",
				fieldValues: { f1: "o1", gone: "x", f2: null },
			}),
		);
		// What the project defines has arrived (the same query the draft reads).
		await waitFor(() => expect(result.current.fields.data).toHaveLength(1));
		await act(async () => {
			await result.current.draft.submit();
		});
		expect(posted(db)[0]?.body).toHaveProperty("fields", {
			f1: "o1",
		});
	});

	it("resetForAnother keeps the values and clears the title and the template", async () => {
		const db = installFakeApi();
		const { result } = renderHook(() => useTaskDraft(project()), { wrapper });
		act(() => result.current.applyTemplate(template()));
		act(() => result.current.set({ title: "First", dueDate: "2026-12-24" }));
		await act(async () => {
			await result.current.submit();
		});
		expect(posted(db)[0]?.body).toMatchObject({ templateId: "tp1" });
		act(() => result.current.resetForAnother());
		expect(result.current.values).toMatchObject({
			title: "",
			description: "Steps",
			priority: "high",
			assigneeIds: ["u1"],
			dueDate: "2026-12-24",
		});
		expect(result.current.template).toBeNull();
		act(() => result.current.set({ title: "Second" }));
		await act(async () => {
			await result.current.submit();
		});
		expect(posted(db)[1]?.body).not.toHaveProperty("templateId");
	});
});
