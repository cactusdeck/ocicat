import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { BODY_LIMIT_BYTES, readBytes, readJson } from "./body";
import { handleError } from "./errors";

function makeApp() {
	const app = new Hono();
	app.post("/echo", async (c) => c.json(await readJson(c)));
	app.onError(handleError);
	return app;
}

const post = (app: Hono, body: string | ReadableStream | null, headers = {}) =>
	app.request("/echo", { method: "POST", body, headers });

describe("readJson", () => {
	it("parses a JSON body", async () => {
		const res = await post(makeApp(), JSON.stringify({ a: 1 }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ a: 1 });
	});

	it("treats an empty body as an empty object", async () => {
		const res = await post(makeApp(), null);
		expect(await res.json()).toEqual({});
	});

	it("rejects malformed JSON with 422 validation", async () => {
		const res = await post(makeApp(), "{nope", { "accept-language": "es" });
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			error: {
				code: "validation",
				message: "El cuerpo de la petición no es JSON válido",
			},
		});
	});

	it("rejects an oversize body with 413 (declared and streamed)", async () => {
		const big = JSON.stringify({ x: "a".repeat(BODY_LIMIT_BYTES) });
		const declared = await post(makeApp(), big, { "accept-language": "es" });
		expect(declared.status).toBe(413);
		expect(await declared.json()).toEqual({
			error: { code: "too_large", message: "La petición es demasiado grande" },
		});

		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(big));
				controller.close();
			},
		});
		const init: RequestInit & { duplex: "half" } = {
			method: "POST",
			body: stream,
			duplex: "half",
		};
		const res = await makeApp().request("/echo", init);
		expect(res.status).toBe(413);
	});
});

describe("readBytes deadline", () => {
	const stalled = () =>
		new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
				// never closes: a client that went quiet
			},
		});

	it("answers 408 when the whole body does not arrive in time", async () => {
		const app = new Hono();
		app.post("/up", async (c) =>
			c.json({ n: (await readBytes(c, 100, 30)).length }),
		);
		app.onError(handleError);
		const res = await app.request("/up", {
			method: "POST",
			body: stalled(),
			duplex: "half",
		} as RequestInit);
		expect(res.status).toBe(408);
		expect(await res.json()).toMatchObject({ error: { code: "timeout" } });
	});

	it("does not interfere with a body that arrives in time", async () => {
		const app = new Hono();
		app.post("/up", async (c) =>
			c.json({ n: (await readBytes(c, 100, 5000)).length }),
		);
		const res = await app.request("/up", { method: "POST", body: "word" });
		expect(await res.json()).toEqual({ n: 4 });
	});
});
