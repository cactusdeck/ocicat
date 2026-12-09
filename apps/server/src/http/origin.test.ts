import { describe, expect, it } from "vitest";
import { makeTestApp } from "../testing/client";

async function probeApp() {
	const t = await makeTestApp();
	for (const method of ["post", "put", "patch", "delete", "get"] as const) {
		t.app[method]("/api/v1/probe", (c) => c.json({ ok: true }));
	}
	return t;
}

describe("origin check", () => {
	it("allows an unsafe request whose Origin equals the public URL", async () => {
		const { client } = await probeApp();
		expect((await client().post("/probe", {})).status).toBe(200);
	});

	it("rejects other origins on every unsafe method with 403 forbidden", async () => {
		const { client } = await probeApp();
		for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
			const res = await client({
				origin: "https://evil.example",
				lang: "es",
			}).request(method, "/probe", {});
			expect(res.status).toBe(403);
			expect(res.body).toEqual({
				error: { code: "forbidden", message: "Origen no permitido" },
			});
		}
	});

	it("rejects near-misses: other port, scheme, subdomain, and the null origin", async () => {
		const { client } = await probeApp();
		for (const origin of [
			"https://ocicat.test:8443",
			"http://ocicat.test",
			"https://evil.ocicat.test",
			"https://ocicat.test.evil.example",
			"null",
		]) {
			expect((await client({ origin }).post("/probe", {})).status).toBe(403);
		}
	});

	it("does not check safe methods", async () => {
		const { client } = await probeApp();
		const res = await client({ origin: "https://evil.example" }).get("/probe");
		expect(res.status).toBe(200);
	});

	it("allows a request with no Origin and no cookie (non-browser client)", async () => {
		const { client } = await probeApp();
		expect((await client({ origin: null }).post("/probe", {})).status).toBe(
			200,
		);
	});

	it("rejects a request with no Origin but a cookie", async () => {
		const { client } = await probeApp();
		const res = await client({ origin: null }).post(
			"/probe",
			{},
			{ cookie: "ocicat_session=abc" },
		);
		expect(res.status).toBe(403);
	});

	it("never emits CORS headers", async () => {
		const { client } = await probeApp();
		const c = client({ origin: "https://evil.example" });
		for (const res of [
			await c.get("/probe"),
			await c.post("/probe", {}),
			await c.request("OPTIONS", "/probe"),
		]) {
			const names = [...res.res.headers.keys()];
			expect(names.filter((n) => n.startsWith("access-control-"))).toEqual([]);
		}
	});

	it("sends Cache-Control: no-store on every /api response, errors included", async () => {
		const { client } = await probeApp();
		const c = client({ origin: "https://evil.example" });
		for (const res of [
			await c.get("/probe"),
			await c.post("/probe", {}),
			await c.get("/nope"),
		]) {
			expect(res.res.headers.get("cache-control")).toBe("no-store");
		}
	});
});
