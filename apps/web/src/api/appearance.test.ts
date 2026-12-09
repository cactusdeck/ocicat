import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { refreshThemes } from "./appearance";
import { queryKeys } from "./queries";

describe("refreshThemes", () => {
	it("refreshes ocicat.json, every space's theme and the instance, whose name shows on other screens", () => {
		const qc = new QueryClient();
		const keys = {
			ocicatJson: queryKeys.ocicatJson,
			instance: queryKeys.instance,
			theme: queryKeys.workspaceTheme("w1"),
			members: queryKeys.members("w1"),
		};
		for (const [name, key] of Object.entries(keys)) qc.setQueryData(key, name);
		refreshThemes(qc);
		const stale = Object.entries(keys)
			.filter(([, key]) => qc.getQueryState(key)?.isInvalidated)
			.map(([name]) => name)
			.sort();
		expect(stale).toEqual(["instance", "ocicatJson", "theme"]);
	});
});
