import { expect, it } from "vitest";
import * as mod from "./index";

it("loads the shared module", () => {
	expect(mod).toBeDefined();
});
