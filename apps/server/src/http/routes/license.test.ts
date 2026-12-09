import { refuseWritesTo } from "@ocicat/core/testing";
import { LicenseStatus } from "@ocicat/shared";
import { describe, expect, it, vi } from "vitest";
import { MODULE_MAX_BYTES } from "../../license/moduleFile";
import { makeTestKeys, signTestLicense } from "../../license/testing";
import {
	type TestModuleOptions,
	testModuleFile,
} from "../../license/testModules";
import { bearer, mintToken } from "../../testing/bearer";
import type { TestClient } from "../../testing/client";
import { bootWork } from "../../testing/work";

const keys = makeTestKeys();
const KEY = signTestLicense(keys.license, {
	buyer: "Acme Studio",
	updatesUntil: "2027-01-01",
});
const LAST6 = KEY.slice(-6);

type ErrorBody = {
	error: {
		code: string;
		message: string;
		details?: { problem?: string; version?: string; field?: string };
	};
};

/** A booted app whose license manager trusts the test keys. */
async function world(app: Parameters<typeof bootWork>[1] = {}) {
	const w = await bootWork({}, { trustedKeys: keys.trusted, ...app });
	const mod = (o: TestModuleOptions = {}) => testModuleFile(keys.module, o);
	return { ...w, mod };
}

/** A request body that counts what was pulled from it, in 64 KB chunks. */
function counted(total: number) {
	let pulled = 0;
	const body = new ReadableStream<Uint8Array>(
		{
			pull(controller) {
				if (pulled >= total) return controller.close();
				const n = Math.min(64 * 1024, total - pulled);
				pulled += n;
				controller.enqueue(new Uint8Array(n));
			},
		},
		{ highWaterMark: 0 },
	);
	return { body, pulled: () => pulled };
}

/** POSTs raw bytes (or a stream) as `client` would, with its cookies and Origin. */
async function upload(
	w: Awaited<ReturnType<typeof world>>,
	client: TestClient | null,
	body: Uint8Array | ReadableStream<Uint8Array>,
	headers: Record<string, string> = {},
) {
	const h: Record<string, string> = {
		origin: w.t.config.publicUrl,
		"content-type": "application/octet-stream",
		...headers,
	};
	if (client && client.cookies.size > 0)
		h.cookie = [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
	const res = await w.t.app.request(
		"/api/v1/admin/license/module",
		{
			method: "POST",
			headers: h,
			body,
			...(body instanceof ReadableStream ? { duplex: "half" } : {}),
		} as RequestInit,
		{ incoming: { socket: { remoteAddress: "203.0.113.1" } } },
	);
	const text = await res.text();
	return {
		status: res.status,
		text,
		body: (text ? JSON.parse(text) : null) as unknown,
	};
}

const ROUTES: [string, string, unknown?][] = [
	["GET", "/admin/license"],
	["PUT", "/admin/license/key", { key: KEY }],
	["DELETE", "/admin/license/key"],
	["POST", "/admin/license/module", {}],
	["DELETE", "/admin/license/module"],
];

describe("license routes: who may call them", { timeout: 30_000 }, () => {
	it("401 without a session; 403 to a member, a guest, a workspace admin and a token", async () => {
		const w = await world();
		const wsAdmin = await w.t.addMember({
			workspace: w.ws.id,
			inviterId: w.admin.userId,
			email: "wsadmin@example.com",
			role: "admin",
		});
		const token = await mintToken(w.ana, w.ws.id);
		for (const [m, path, body] of ROUTES) {
			const label = `${m} ${path}`;
			expect((await w.t.client().request(m, path, body)).status, label).toBe(
				401,
			);
			expect((await w.bea.client.request(m, path, body)).status, label).toBe(
				403,
			);
			expect((await w.gus.client.request(m, path, body)).status, label).toBe(
				403,
			);
			expect((await wsAdmin.client.request(m, path, body)).status, label).toBe(
				403,
			);
			const byToken = await w.t
				.client({ origin: null })
				.request(m, path, body, bearer(token.token));
			expect(byToken.status, label).toBe(403);
		}
		// Nothing of theirs got through.
		expect((await w.ana.get("/admin/license")).body).toEqual({
			license: null,
			module: null,
		});
	});

	it("the body of someone who may not upload is never read, however large", async () => {
		const w = await world();
		const install = vi.spyOn(w.t.license, "installModule");
		const big = counted(MODULE_MAX_BYTES * 2);
		const res = await upload(w, w.bea.client, big.body);
		expect(res.status).toBe(403);
		expect(big.pulled()).toBe(0);
		const anon = counted(MODULE_MAX_BYTES * 2);
		expect((await upload(w, null, anon.body)).status).toBe(401);
		expect(anon.pulled()).toBe(0);
		expect(install).not.toHaveBeenCalled();
	});
});

describe("GET /admin/license", { timeout: 30_000 }, () => {
	it("says what the installation has: nothing at first", async () => {
		const w = await world();
		const res = await w.ana.get<LicenseStatus>("/admin/license");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ license: null, module: null });
		expect(res.res.headers.get("cache-control")).toBe("no-store");
	});
});

describe("PUT and DELETE /admin/license/key", { timeout: 30_000 }, () => {
	it("saves a valid key and answers its buyer, edition, end of updates and last 6, never the key", async () => {
		const w = await world();
		const put = await w.ana.put<LicenseStatus>("/admin/license/key", {
			key: KEY,
		});
		expect(put.status).toBe(200);
		expect(LicenseStatus.parse(put.body)).toEqual({
			license: {
				buyer: "Acme Studio",
				edition: "pro",
				updatesUntil: "2027-01-01",
				last6: LAST6,
				expired: false,
			},
			module: null,
		});
		expect(put.text).not.toContain(KEY);
		const get = await w.ana.get<LicenseStatus>("/admin/license");
		expect(get.body).toEqual(put.body);
		expect(get.text).not.toContain(KEY);

		const removed = await w.ana.delete<LicenseStatus>("/admin/license/key");
		expect(removed.status).toBe(200);
		expect(removed.body).toEqual({ license: null, module: null });
	});

	it("a key that does not verify is 422 with its problem, and nothing changes", async () => {
		const w = await world();
		await w.ana.put("/admin/license/key", { key: KEY });
		const other = signTestLicense(makeTestKeys().license);
		const cases: [unknown, string][] = [
			[{ key: "OCICAT1.none.none" }, "malformed"],
			[{ key: other }, "unknown_key"],
			[{ key: "" }, "malformed"],
			[{}, "malformed"],
			[{ key: 42 }, "malformed"],
		];
		for (const [body, problem] of cases) {
			const res = await w.ana.put<ErrorBody>("/admin/license/key", body);
			expect(res.status, JSON.stringify(body)).toBe(422);
			expect(res.body.error.code).toBe("validation");
			expect(res.body.error.details?.problem).toBe(problem);
			expect(res.text).not.toContain(other);
		}
		expect(
			(await w.ana.get<LicenseStatus>("/admin/license")).body.license?.last6,
		).toBe(LAST6);
	});

	it("says why in the request's language, English without the header", async () => {
		const w = await world();
		const body = { key: "OCICAT1.not.a-key" };
		const en = await w.ana.request<ErrorBody>(
			"PUT",
			"/admin/license/key",
			body,
			{ "accept-language": "" },
		);
		expect(en.status).toBe(422);
		expect(en.body.error.details?.problem).toBe("malformed");
		expect(en.body.error.message).toBe(
			"The file or key is not in the expected format.",
		);
		const es = await w.ana.put<ErrorBody>("/admin/license/key", body);
		expect(es.body.error.message).toBe(
			"El archivo o la clave no tiene el formato esperado.",
		);
	});

	it("the module's detail is in the request's language, in the refusal and in the status", async () => {
		const w = await world();
		await w.ana.put("/admin/license/key", { key: KEY });
		const broken = w.mod({ files: { "server.mjs": "export default 1;" } });
		for (const [lang, detail] of [
			["en", "The module's default export is not an extension"],
			["es", "El módulo no exporta por defecto una extensión"],
		] as const) {
			const res = await upload(w, w.ana, broken, { "accept-language": lang });
			expect(res.status).toBe(422);
			expect(
				(res.body as ErrorBody).error.details as { detail?: string },
			).toMatchObject({ detail: expect.stringContaining(detail) });
		}
	});

	it("a body that is not JSON is refused like any malformed key: 422 with its problem", async () => {
		const w = await world();
		const res = await w.ana.put<ErrorBody>(
			"/admin/license/key",
			`{"key": "${KEY}`,
		);
		expect(res.status).toBe(422);
		expect(res.body.error.code).toBe("validation");
		expect(res.body.error.details).toEqual({
			field: "key",
			problem: "malformed",
		});
		expect(res.text).not.toContain(KEY);
	});

	it("a key the database cannot save: a 500 that carries neither the key nor its encryption, in the answer or the log", async () => {
		const w = await world();
		const sealed = await w.t.ctx.secrets.encrypt(KEY);
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const undo = await refuseWritesTo(w.t.ctx, "instance_settings");
		try {
			const res = await w.ana.put<ErrorBody>("/admin/license/key", {
				key: KEY,
			});
			expect(res.status).toBe(500);
			const logged = [
				...error.mock.calls.flat(),
				...warn.mock.calls.flat(),
				...w.t.ctx.warnings,
			]
				.map(String)
				.join("\n");
			for (const secret of [KEY, KEY.slice(-7), sealed, sealed.slice(-12)]) {
				expect(logged.includes(secret), "the log names it").toBe(false);
				expect(res.text.includes(secret), "the answer names it").toBe(false);
			}
			// The failure was logged, generically.
			expect(logged).toContain("The license key could not be saved");
		} finally {
			await undo();
			error.mockRestore();
			warn.mockRestore();
		}
		expect(
			(await w.ana.get<LicenseStatus>("/admin/license")).body.license,
		).toBeNull();
	});

	it("a build that trusts no key says so", async () => {
		const w = await bootWork({}, { trustedKeys: { license: [], module: [] } });
		const res = await w.ana.put<ErrorBody>("/admin/license/key", {
			key: KEY,
		});
		expect(res.status).toBe(422);
		expect(res.body.error.details?.problem).toBe("no_trusted_keys");
		expect(res.text).not.toContain(KEY);
	});
});

describe("POST and DELETE /admin/license/module", { timeout: 60_000 }, () => {
	it("a signed module goes active at once; removing it keeps the key; no answer carries the key", async () => {
		const w = await world();
		const texts: string[] = [];
		texts.push((await w.ana.put("/admin/license/key", { key: KEY })).text);
		const up = await upload(w, w.ana, w.mod());
		texts.push(up.text);
		expect(up.status).toBe(200);
		expect(LicenseStatus.parse(up.body).module).toEqual({
			id: "sample",
			version: "1.0.0",
			ocicat: "0.0",
			publishedAt: "2026-11-01",
			state: "active",
			problem: null,
			detail: null,
		});
		expect((await w.ana.get("/api/v1/ext/sample/hello")).status).toBe(200);
		const read = await w.ana.get<LicenseStatus>("/admin/license");
		texts.push(read.text);
		expect(read.body.module?.state).toBe("active");

		const removed = await w.ana.delete<LicenseStatus>("/admin/license/module");
		texts.push(removed.text);
		expect(removed.status).toBe(200);
		expect(removed.body.module).toBeNull();
		expect(removed.body.license?.last6).toBe(LAST6);
		expect((await w.ana.get("/api/v1/ext/sample/hello")).status).toBe(404);
		texts.push((await w.ana.delete("/admin/license/key")).text);
		for (const text of texts) expect(text).not.toContain(KEY);
	});

	it("without a key the module is kept inactive, and the key then turns it on", async () => {
		const w = await world();
		const up = await upload(w, w.ana, w.mod());
		expect(up.status).toBe(200);
		expect((up.body as LicenseStatus).module).toMatchObject({
			state: "inactive",
			problem: "no_license",
		});
		const put = await w.ana.put<LicenseStatus>("/admin/license/key", {
			key: KEY,
		});
		expect(put.body.module?.state).toBe("active");
	});

	it("a refused file is 422 with its problem (and the version that runs for another version)", async () => {
		const w = await world();
		await w.ana.put("/admin/license/key", { key: KEY });
		const other = await upload(w, w.ana, w.mod({ ocicat: "9.9" }));
		expect(other.status).toBe(422);
		expect((other.body as ErrorBody).error.details).toEqual({
			problem: "other_version",
			version: "0.0",
		});
		const garbage = await upload(w, w.ana, new TextEncoder().encode("{}"));
		expect(garbage.status).toBe(422);
		expect((garbage.body as ErrorBody).error.details?.problem).toBe(
			"malformed",
		);
		const empty = await upload(w, w.ana, new Uint8Array(0));
		expect((empty.body as ErrorBody).error.details?.problem).toBe("malformed");
		expect(
			(await w.ana.get<LicenseStatus>("/admin/license")).body.module,
		).toBeNull();
	});

	it("over 10 MB is 413: refused on its Content-Length before a byte is read", async () => {
		const w = await world();
		const install = vi.spyOn(w.t.license, "installModule");
		const big = counted(MODULE_MAX_BYTES + 1);
		const res = await upload(w, w.ana, big.body, {
			"content-length": String(MODULE_MAX_BYTES + 1),
		});
		expect(res.status).toBe(413);
		expect((res.body as ErrorBody).error.code).toBe("too_large");
		expect(big.pulled()).toBe(0);
		expect(install).not.toHaveBeenCalled();
	});

	it("over 10 MB is 413: cut as it arrives when no length is declared", async () => {
		const w = await world();
		const install = vi.spyOn(w.t.license, "installModule");
		const total = MODULE_MAX_BYTES * 3;
		const big = counted(total);
		const res = await upload(w, w.ana, big.body);
		expect(res.status).toBe(413);
		expect((res.body as ErrorBody).error.code).toBe("too_large");
		// Stopped just past the limit, not at the end of the body.
		expect(big.pulled()).toBeGreaterThan(MODULE_MAX_BYTES);
		expect(big.pulled()).toBeLessThan(MODULE_MAX_BYTES + 1024 * 1024);
		expect(install).not.toHaveBeenCalled();
	});

	it("exactly 10 MB is read and judged by the manager", async () => {
		const w = await world();
		const res = await upload(w, w.ana, new Uint8Array(MODULE_MAX_BYTES));
		expect(res.status).toBe(422);
		expect((res.body as ErrorBody).error.details?.problem).toBe("malformed");
	});

	it("while Ocicat closes, an upload and a key that would activate are 503", async () => {
		const w = await world();
		await upload(w, w.ana, w.mod());
		w.t.extensions.close();
		const key = await w.ana.put<ErrorBody>("/admin/license/key", { key: KEY });
		expect(key.status).toBe(503);
		expect(key.body.error.code).toBe("unavailable");
		const up = await upload(w, w.ana, w.mod({ version: "1.0.1" }));
		expect(up.status).toBe(503);
		expect(up.text).not.toContain(KEY);
	});
});
