import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { BODY_LIMIT_BYTES, readJson } from "./body";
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
		const res = await post(makeApp(), "{nope");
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
		const declared = await post(makeApp(), big);
		expect(declared.status).toBe(413);
		expect(await declared.json()).toEqual({
			error: { code: "validation", message: "La petición es demasiado grande" },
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
