import { DENSITIES } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { seedUser } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { rejection } from "../testing/taskFixtures";
import { updateProfile } from "./users";

describe("density preference", () => {
	it("lists the two densities", () => {
		expect([...DENSITIES]).toEqual(["comfortable", "compact"]);
	});

	it("is comfortable by default and updateProfile changes it", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const actor = { kind: "user", userId: user.id, via: "web" } as const;
		const same = await updateProfile(ctx, actor, { name: "Ana" });
		expect(same.density).toBe("comfortable");
		const me = await updateProfile(ctx, actor, { density: "compact" });
		expect(me.density).toBe("compact");
		expect(me.theme).toBe(same.theme);
		const back = await updateProfile(ctx, actor, { density: "comfortable" });
		expect(back.density).toBe("comfortable");
	});

	it("rejects an unknown density", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const err = await rejection(
			updateProfile(
				ctx,
				{ kind: "user", userId: user.id, via: "web" },
				{ density: "tiny" as never },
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
				{ density: "compact" },
			),
		);
		expect(err?.code).toBe("forbidden");
	});
});
