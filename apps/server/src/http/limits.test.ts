import { OcicatError } from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { createLimits } from "./limits";

describe("createLimits", () => {
	it("never drops a live per-account sign-in counter, whatever other accounts and networks are counted", () => {
		let now = 0;
		const limits = createLimits(() => now);
		// The route counts the account and, per address, the network: only the
		// account reaches this limit.
		const count = (account: string, _network: string) =>
			limits.loginAccount.hit(account);
		// Many networks hold their share of accounts...
		for (let n = 0; n < 50; n++)
			for (let i = 0; i < 1000; i++) count(`n${n}-${i}`, `net${n}`);
		// ...the account's counter is spent from one more network (in fewer than
		// 30 hits if another account shares its slot by chance)...
		now += 1;
		let spent = 0;
		for (; spent <= 30; spent++)
			try {
				count("victim", "z");
			} catch {
				break;
			}
		expect(spent).toBeGreaterThan(0);
		expect(spent).toBeLessThanOrEqual(30);
		expect(() => count("victim", "z")).toThrow(OcicatError);
		// ...and that network counts other accounts until it holds the most.
		for (let i = 0; i < 1000; i++)
			try {
				count(`z-${i}`, "z");
			} catch {}
		for (const network of ["z", "elsewhere"])
			expect(() => count("victim", network)).toThrow(OcicatError);
		// The window still ends on time.
		now += 5 * 60 * 1000;
		count("victim", "elsewhere");
	});
});
