import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SERVICES = join(fileURLToPath(import.meta.url), "../../services");

// E3-04b: the undo engine sends every set as one JSON parameter
// (`inJsonList`, `jsonRows`): the same SQL text for any number of events.
it("undoSnapshot.ts, undoPlan.ts and undoApply.ts use neither inArray nor a multi-row values list", () => {
	for (const file of ["undoSnapshot.ts", "undoPlan.ts", "undoApply.ts"]) {
		const source = readFileSync(join(SERVICES, file), "utf8");
		expect([file, source.includes("inArray(")]).toEqual([file, false]);
		expect([file, source.includes(".values([")]).toEqual([file, false]);
	}
});
