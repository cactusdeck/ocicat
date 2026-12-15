import { CONTENT_WIDTHS } from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { seedUser } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { rejection } from "../testing/taskFixtures";
import { updateProfile } from "./users";

describe("contentWidth preference", () => {
	it("lists the two content widths", () => {
		expect([...CONTENT_WIDTHS]).toEqual(["contained", "full"]);
	});

	it("is contained by default and updateProfile changes it", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const actor = { kind: "user", userId: user.id, via: "web" } as const;
		const same = await updateProfile(ctx, actor, { name: "Ana" });
		expect(same.contentWidth).toBe("contained");
		const me = await updateProfile(ctx, actor, { contentWidth: "full" });
		expect(me.contentWidth).toBe("full");
		expect(me.theme).toBe(same.theme);
		const back = await updateProfile(ctx, actor, { contentWidth: "contained" });
		expect(back.contentWidth).toBe("contained");
	});

	it("rejects an unknown contentWidth", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const err = await rejection(
			updateProfile(
				ctx,
				{ kind: "user", userId: user.id, via: "web" },
				{ contentWidth: "huge" as never },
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
				{ contentWidth: "full" },
			),
		);
		expect(err?.code).toBe("forbidden");
	});
});
