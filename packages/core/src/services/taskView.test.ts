import { TASK_VIEWS } from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { seedUser } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { rejection } from "../testing/taskFixtures";
import { updateProfile } from "./users";

describe("taskView preference", () => {
	it("lists drawer and modal", () => {
		expect([...TASK_VIEWS]).toEqual(["drawer", "modal"]);
	});

	it("is drawer by default and updateProfile changes it", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const actor = { kind: "user", userId: user.id, via: "web" } as const;
		const same = await updateProfile(ctx, actor, { name: "Ana" });
		expect(same.taskView).toBe("drawer");
		const me = await updateProfile(ctx, actor, { taskView: "modal" });
		expect(me.taskView).toBe("modal");
		expect(me.contentWidth).toBe(same.contentWidth);
		const back = await updateProfile(ctx, actor, { taskView: "drawer" });
		expect(back.taskView).toBe("drawer");
	});

	it("rejects an unknown taskView", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const err = await rejection(
			updateProfile(
				ctx,
				{ kind: "user", userId: user.id, via: "web" },
				{ taskView: "page" as never },
			),
		);
		expect(err?.code).toBe("validation");
	});

	it("a token cannot change it", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const err = await rejection(
			updateProfile(
				ctx,
				{
					kind: "user",
					userId: user.id,
					via: "api",
					token: {
						id: "t",
						workspaceId: "w",
						scope: "write",
						projectIds: null,
						clientName: null,
					},
				},
				{ taskView: "modal" },
			),
		);
		expect(err?.code).toBe("forbidden");
	});
});
