import { expect, it } from "vitest";
import * as mod from "./index";

it("loads the web module", () => {
	expect(mod).toBeDefined();
});
