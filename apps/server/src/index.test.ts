import { expect, it } from "vitest";
import * as mod from "./index";

it("loads the server module", () => {
	expect(mod).toBeDefined();
});
