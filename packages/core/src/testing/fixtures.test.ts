import { ViewConfig } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { makeView, seedUser, seedWorkspace } from "./fixtures";
import { createTestCtx } from "./harness";

describe("makeView", () => {
	it("stores a default config that parses with the shared ViewConfig", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const row = await makeView(ctx, { workspaceId: ws.id, ownerId: user.id });
		expect(ViewConfig.parse(JSON.parse(row.config))).toEqual({
			layout: "list",
			filter: { conditions: [] },
			sort: { field: "rank", dir: "asc" },
			groupBy: "none",
		});
	});
});
