import { expect, it } from "vitest";
import * as mod from "./index";

it("loads the core module", () => {
	expect(mod).toBeDefined();
});
