import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../i18n";
import {
	ApiError,
	anonymousGet,
	api,
	publicGet,
	upload,
	uploadWithProgress,
} from "./client";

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

describe("publicGet()", () => {
	it("revalidates every time: the server lets a proxy keep the document for a minute, a page must not", async () => {
		const fetchMock = vi.fn().mockResolvedValue(json(200, { ok: true }));
		vi.stubGlobal("fetch", fetchMock);
		try {
			await publicGet("/.well-known/ocicat.json", new AbortController().signal);
			const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
			expect(init.cache).toBe("no-cache");
		} finally {
			vi.unstubAllGlobals();
		}
	});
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

	it("maps a 200 with an HTML body to ApiError 'unknown'", async () => {
		fetchMock.mockResolvedValue(
			new Response("<!doctype html><html></html>", {
				status: 200,
				headers: { "content-type": "text/html" },
			}),
		);
		const err = await rejection(api("GET", "/instance"));
		expect(err.code).toBe("unknown");
		expect(err.status).toBe(200);
		expect(err.message).toBe("Algo salió mal. Inténtalo de nuevo.");
	});

	it("maps a 200 with an empty body to ApiError 'unknown'", async () => {
		fetchMock.mockResolvedValue(new Response("", { status: 200 }));
		const err = await rejection(api("GET", "/instance"));
		expect(err.code).toBe("unknown");
	});

	it("maps a connection dropped mid-body to 'network'", async () => {
		const res = new Response("{}", { status: 200 });
		vi.spyOn(res, "json").mockRejectedValue(new TypeError("terminated"));
		fetchMock.mockResolvedValue(res);
		const err = await rejection(api("GET", "/instance"));
		expect(err.code).toBe("network");
	});

	it("maps a JSON error body without the envelope to 'unknown'", async () => {
		fetchMock.mockResolvedValue(json(500, { message: "boom" }));
		const err = await rejection(api("GET", "/instance"));
		expect(err.code).toBe("unknown");
		expect(err.status).toBe(500);
	});

	it.each([
		[413, "too_large"],
		[408, "timeout"],
	] as const)("keeps the server's %s code '%s'", async (status, code) => {
		fetchMock.mockResolvedValue(
			json(status, { error: { code, message: "No" } }),
		);
		const err = await rejection(api("POST", "/x", {}));
		expect(err.code).toBe(code);
	});

	it("keeps the server's 'internal' code", async () => {
		fetchMock.mockResolvedValue(
			json(500, { error: { code: "internal", message: "Algo salió mal" } }),
		);
		const err = await rejection(api("GET", "/instance"));
		expect(err.code).toBe("internal");
	});

	it("rethrows an aborted request as-is so query cancellation works", async () => {
		const abort = new DOMException("aborted", "AbortError");
		fetchMock.mockRejectedValue(abort);
		await expect(api("GET", "/instance")).rejects.toBe(abort);
	});
});

describe("upload()", () => {
	const fetchMock = vi.fn();
	beforeEach(async () => {
		await activateLocale("es");
		vi.stubGlobal("fetch", fetchMock);
	});
	afterEach(() => {
		fetchMock.mockReset();
		vi.unstubAllGlobals();
	});

	it("posts the file as the body with its type and its name in the query", async () => {
		fetchMock.mockResolvedValue(json(201, { id: "a1" }));
		const file = new Blob(["abc"], { type: "image/png" });
		await expect(
			upload("/tasks/t1/attachments", file, "my photo.png"),
		).resolves.toEqual({ id: "a1" });
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe("/api/v1/tasks/t1/attachments?name=my%20photo.png");
		expect(init.method).toBe("POST");
		expect(init.body).toBe(file);
		expect(new Headers(init.headers).get("content-type")).toBe("image/png");
	});

	it("reports failures like api() does", async () => {
		fetchMock.mockResolvedValue(
			json(429, {
				error: { code: "rate_limited", message: "Too many uploads" },
			}),
		);
		const err = await rejection(
			upload("/tasks/t1/attachments", new Blob(["x"]), "a.txt"),
		);
		expect(err.code).toBe("rate_limited");
		expect(err.status).toBe(429);
	});
});

describe("the language of every request", () => {
	/** A stand-in for `XMLHttpRequest` that keeps the headers it was given and answers 201. */
	class FakeXhr {
		static last: FakeXhr | null = null;
		readonly headers = new Map<string, string>();
		readonly upload = { addEventListener() {} };
		status = 0;
		responseText = "";
		private onLoad: (() => void) | null = null;
		constructor() {
			FakeXhr.last = this;
		}
		open() {}
		setRequestHeader(name: string, value: string) {
			this.headers.set(name.toLowerCase(), value);
		}
		addEventListener(type: string, fn: () => void) {
			if (type === "load") this.onLoad = fn;
		}
		send() {
			this.status = 201;
			this.responseText = "{}";
			this.onLoad?.();
		}
	}

	const fetchMock = vi.fn();
	beforeEach(async () => {
		await activateLocale("es");
		fetchMock.mockImplementation(async () => json(200, {}));
		vi.stubGlobal("fetch", fetchMock);
		vi.stubGlobal("XMLHttpRequest", FakeXhr);
	});
	afterEach(async () => {
		fetchMock.mockReset();
		vi.unstubAllGlobals();
		await activateLocale("es");
	});

	const sent = () =>
		fetchMock.mock.calls.map(([, init]) =>
			new Headers((init as RequestInit).headers).get("accept-language"),
		);

	it("says the language on screen, whichever way it goes", async () => {
		const signal = new AbortController().signal;
		await api("GET", "/instance");
		await publicGet("/.well-known/ocicat.json", signal);
		await anonymousGet("/public/boards/x", signal);
		await upload("/tasks/t1/attachments", new Blob(["x"]), "a.txt");
		expect(sent()).toEqual(["es", "es", "es", "es"]);
		await uploadWithProgress(
			"/tasks/t1/attachments",
			new Blob(["x"]),
			"a.txt",
			() => {},
		);
		expect(FakeXhr.last?.headers.get("accept-language")).toBe("es");
	});

	it("follows a change of language from the next request on", async () => {
		await api("GET", "/instance");
		await activateLocale("en");
		await api("GET", "/instance");
		await uploadWithProgress(
			"/tasks/t1/attachments",
			new Blob(["x"]),
			"a.txt",
			() => {},
		);
		expect(sent()).toEqual(["es", "en"]);
		expect(FakeXhr.last?.headers.get("accept-language")).toBe("en");
	});
});

describe("index.html", () => {
	it("is in English until a language is chosen", () => {
		const html = readFileSync(
			resolve(import.meta.dirname, "../../index.html"),
			"utf8",
		);
		expect(html).toContain('<html lang="en">');
	});
});
