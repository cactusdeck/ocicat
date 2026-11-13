import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../i18n";
import { ApiError, api } from "./client";

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
	try {
		await promise;
	} catch (e) {
		if (e instanceof ApiError) return e;
		throw e;
	}
	throw new Error("expected the call to reject");
}

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

describe("api()", () => {
	const fetchMock = vi.fn();
	beforeEach(async () => {
		await activateLocale("es");
		vi.stubGlobal("fetch", fetchMock);
	});
	afterEach(() => {
		fetchMock.mockReset();
		vi.unstubAllGlobals();
	});

	it("sends JSON with same-origin credentials under /api/v1", async () => {
		fetchMock.mockResolvedValue(json(200, { ok: true }));
		const out = await api<{ ok: boolean }>("POST", "/auth/login", { a: 1 });
		expect(out).toEqual({ ok: true });
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe("/api/v1/auth/login");
		expect(init.method).toBe("POST");
		expect(init.credentials).toBe("same-origin");
		expect(init.body).toBe('{"a":1}');
		expect(new Headers(init.headers).get("content-type")).toBe(
			"application/json",
		);
	});

	it("sends no body or content-type on GET", async () => {
		fetchMock.mockResolvedValue(json(200, {}));
		await api("GET", "/instance");
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.body).toBeUndefined();
		expect(new Headers(init.headers).has("content-type")).toBe(false);
	});

	it("resolves undefined on 204", async () => {
		fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
		await expect(api("DELETE", "/teams/1")).resolves.toBeUndefined();
	});

	it("turns a 409 standard body into an ApiError with code 'conflict'", async () => {
		fetchMock.mockResolvedValue(
			json(409, {
				error: {
					code: "conflict",
					message: "Ya existe",
					details: { field: "slug" },
				},
			}),
		);
		const err = await rejection(api("POST", "/workspaces", {}));
		expect(err).toBeInstanceOf(ApiError);
		expect(err.code).toBe("conflict");
		expect(err.status).toBe(409);
		expect(err.message).toBe("Ya existe");
		expect(err.details).toEqual({ field: "slug" });
	});

	it("maps a network failure to code 'network' with a translated message", async () => {
		fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
		const err = await rejection(api("GET", "/instance"));
		expect(err).toBeInstanceOf(ApiError);
		expect(err.code).toBe("network");
		expect(err.status).toBe(0);
		expect(err.message).toBe("No se pudo conectar con el servidor");
		await activateLocale("en");
		const err2 = await rejection(api("GET", "/instance"));
		expect(err2.message).toBe("Could not reach the server");
	});

	it("maps a non-standard error body to code 'unknown'", async () => {
		fetchMock.mockResolvedValue(new Response("<html>", { status: 502 }));
		const err = await rejection(api("GET", "/instance"));
		expect(err.code).toBe("unknown");
		expect(err.status).toBe(502);
	});
});
