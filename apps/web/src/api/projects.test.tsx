import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { Providers } from "../app/providers";
import { makeTeam } from "../testing/fixtures";
import { installFakeApi } from "../testing/server";
import {
	useProject,
	useProjectAccess,
	useProjectPeople,
	useSetProjectAccess,
} from "./projects";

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
