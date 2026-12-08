import { useQueryClient } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { Providers } from "../app/providers";
import { makeTask, makeTeam } from "../testing/fixtures";
import { installFakeApi } from "../testing/server";
import {
	useProject,
	useProjectAccess,
	useProjectPeople,
	useSetProjectAccess,
	useSetProjectArchived,
	useUpdateProject,
	useUpdateStatus,
} from "./projects";
import { useMoveTask, useTaskByRef } from "./tasks";

const wrapper = ({ children }: { children: ReactNode }) => (
	<Providers>{children}</Providers>
);

describe("project hooks", () => {
	it("reads a project by key, its access and its people", async () => {
		installFakeApi();
		const project = renderHook(() => useProject("w1", "PUL"), { wrapper });
		await waitFor(() => expect(project.result.current.data?.key).toBe("PUL"));
		const access = renderHook(() => useProjectAccess("p1"), { wrapper });
		await waitFor(() =>
			expect(access.result.current.data?.visibility).toBe("workspace"),
		);
		const people = renderHook(() => useProjectPeople("p1"), { wrapper });
		await waitFor(() => expect(people.result.current.data).toHaveLength(2));
	});

	it("does not ask for anything without a workspace or a reference", () => {
		const db = installFakeApi();
		renderHook(() => useProject(undefined, "PUL"), { wrapper });
		renderHook(() => useProjectAccess(undefined), { wrapper });
		expect(db.reads).toEqual([]);
	});

	it("saves the access list and refreshes it", async () => {
		const db = installFakeApi({ teams: { w1: [makeTeam()] } });
		const access = renderHook(
			() => ({
				read: useProjectAccess("p1"),
				save: useSetProjectAccess("w1", "p1"),
			}),
			{ wrapper },
		);
		await waitFor(() => expect(access.result.current.read.data).toBeDefined());
		await access.result.current.save.mutateAsync({
			visibility: "restricted",
			teamIds: ["t1"],
			memberIds: [],
		});
		await waitFor(() =>
			expect(access.result.current.read.data).toEqual({
				visibility: "restricted",
				teamIds: ["t1"],
				memberIds: [],
			}),
		);
		expect(db.calls.at(-1)).toMatchObject({
			method: "PUT",
			path: "/projects/p1/access",
		});
	});
});

describe("cache refreshes of the final wave", () => {
	const readsOf = (db: { reads: string[] }, path: string) =>
		db.reads.filter((r) => r === path).length;

	it("a status change refreshes a task read by reference", async () => {
		const db = installFakeApi({ tasks: [makeTask({ number: 1 })] });
		const both = renderHook(
			() => ({
				task: useTaskByRef("w1", "PUL-1"),
				rename: useUpdateStatus("p1"),
			}),
			{ wrapper },
		);
		await waitFor(() => expect(both.result.current.task.data).toBeDefined());
		const before = readsOf(db, "/workspaces/w1/tasks/PUL-1");
		await both.result.current.rename.mutateAsync({
			id: "p1-s2",
			name: "Under way",
		});
		await waitFor(() =>
			expect(readsOf(db, "/workspaces/w1/tasks/PUL-1")).toBe(before + 1),
		);
	});

	it("renaming the project key refreshes a task read by its old reference", async () => {
		const db = installFakeApi({ tasks: [makeTask({ number: 1 })] });
		const both = renderHook(
			() => ({
				task: useTaskByRef("w1", "PUL-1"),
				update: useUpdateProject("w1"),
			}),
			{ wrapper },
		);
		await waitFor(() => expect(both.result.current.task.data).toBeDefined());
		const before = readsOf(db, "/workspaces/w1/tasks/PUL-1");
		await both.result.current.update.mutateAsync({ id: "p1", key: "WEB" });
		await waitFor(() =>
			expect(readsOf(db, "/workspaces/w1/tasks/PUL-1")).toBe(before + 1),
		);
	});

	it("moving a task refreshes the status totals of the project detail", async () => {
		installFakeApi({
			tasks: [makeTask({ number: 1, statusId: "p1-s1" })],
		});
		const both = renderHook(
			() => ({ project: useProject("w1", "PUL"), move: useMoveTask() }),
			{ wrapper },
		);
		const count = (statusId: string) =>
			both.result.current.project.data?.statuses.find((x) => x.id === statusId)
				?.taskCount;
		await waitFor(() => expect(count("p1-s1")).toBe(1));
		await both.result.current.move.mutateAsync({
			id: "t1",
			statusId: "p1-s2",
			afterTaskId: null,
		});
		await waitFor(() => expect(count("p1-s2")).toBe(1));
		expect(count("p1-s1")).toBe(0);
	});

	it("archives and restores with one hook; with awaitRefresh off the answer does not wait for the lists", async () => {
		installFakeApi();
		const hook = renderHook(
			() => ({
				qc: useQueryClient(),
				fast: useSetProjectArchived("w1", { awaitRefresh: false }),
				slow: useSetProjectArchived("w1"),
			}),
			{ wrapper },
		);
		const spy = vi
			.spyOn(hook.result.current.qc, "invalidateQueries")
			.mockImplementation(() => new Promise(() => {}));
		// Resolves although the refresh never finishes.
		await hook.result.current.fast.mutateAsync({ id: "p2", archived: true });
		expect(spy).toHaveBeenCalled();
		spy.mockRestore();
		await hook.result.current.slow.mutateAsync({ id: "p2", archived: false });
	});
});
