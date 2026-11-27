import * as core from "@cactusdeck/pulso-core";
import { describe, expect, it, vi } from "vitest";
import { bootWork } from "../testing/work";
import { makeTestKeys, signTestLicense } from "./testing";
import { testModuleFile } from "./testModules";

// The permission check is a read of the database: on a real PostgreSQL (a pool) two of them can
// answer in any order. Here the first one answers late on purpose, on every engine.
vi.mock("@cactusdeck/pulso-core", async (importOriginal) => {
	const real = await importOriginal<typeof core>();
	return { ...real, assertCan: vi.fn(real.assertCan) };
});

const keys = makeTestKeys();
const KEY = signTestLicense(keys.license, { updatesUntil: "2027-01-01" });

describe("LicenseManager: calls take their turn when they are made", {
	timeout: 60_000,
}, () => {
	it("two uploads at once: the one made second ends active even when its permission check answers first", async () => {
		const w = await bootWork({}, { trustedKeys: keys.trusted });
		const license = w.t.license;
		await license.setKey(w.admin, KEY);
		const check = vi.mocked(core.assertCan);
		const real = check.getMockImplementation();
		if (!real) throw new Error("assertCan is not wrapped");
		check.mockImplementationOnce(async (...args) => {
			await new Promise((r) => setTimeout(r, 80));
			return real(...args);
		});
		const order: string[] = [];
		const host = w.t.extensions;
		const activate = host.activate.bind(host);
		host.activate = async (ext) => {
			order.push(ext.version);
			return activate(ext);
		};
		const [a, b] = await Promise.all([
			license.installModule(
				w.admin,
				testModuleFile(keys.module, { version: "1.0.0" }),
			),
			license.installModule(
				w.admin,
				testModuleFile(keys.module, { version: "2.0.0" }),
			),
		]);
		expect(order).toEqual(["1.0.0", "2.0.0"]);
		expect(a.module?.version).toBe("1.0.0");
		expect(b.module?.version).toBe("2.0.0");
		expect(host.status()).toMatchObject({ state: "active", version: "2.0.0" });
	});

	it("a refusal still comes at once, without waiting for the work in progress", async () => {
		const w = await bootWork({}, { trustedKeys: keys.trusted });
		const license = w.t.license;
		await license.setKey(w.admin, KEY);
		const host = w.t.extensions;
		const activate = host.activate.bind(host);
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		host.activate = async (ext) => {
			await held;
			return activate(ext);
		};
		const install = license.installModule(
			w.admin,
			testModuleFile(keys.module, { version: "1.0.0" }),
		);
		const member = { kind: "user", userId: w.bea.user.id, via: "web" } as const;
		await expect(license.removeKey(member)).rejects.toMatchObject({
			code: "forbidden",
		});
		release();
		await install;
	});

	it("after a refusal in the queue, a later admin call still takes its turn, once the work in progress ends", async () => {
		const w = await bootWork({}, { trustedKeys: keys.trusted });
		const license = w.t.license;
		await license.setKey(w.admin, KEY);
		const host = w.t.extensions;
		const activate = host.activate.bind(host);
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		host.activate = async (ext) => {
			await held;
			return activate(ext);
		};
		const install = license.installModule(
			w.admin,
			testModuleFile(keys.module, { version: "1.0.0" }),
		);
		const member = { kind: "user", userId: w.bea.user.id, via: "web" } as const;
		const refused = license.removeKey(member);
		const later = license.removeModule(w.admin);
		let settled = false;
		later.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
		await expect(refused).rejects.toMatchObject({ code: "forbidden" });
		await new Promise((r) => setTimeout(r, 50));
		expect(settled, "it waits for the install").toBe(false);
		release();
		expect((await install).module?.version).toBe("1.0.0");
		expect((await later).module).toBeNull();
		expect((await license.status()).module).toBeNull();
	});
});
