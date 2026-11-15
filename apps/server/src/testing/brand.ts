import type { TestApp, TestClient } from "./client";

/** The smallest bytes the logo sniffer takes for a PNG. */
export const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);

/** A logo upload: the body is the raw bytes, sent with the client's cookies and Origin. */
export async function putBytes(
	t: TestApp,
	client: TestClient,
	path: string,
	bytes: Uint8Array,
	headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown; text: string }> {
	const h: Record<string, string> = {
		origin: t.config.publicUrl,
		"content-type": "application/octet-stream",
		...headers,
	};
	if (client.cookies.size > 0 && h.cookie === undefined)
		h.cookie = [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
	const res = await t.app.request(
		`/api/v1${path}`,
		{ method: "POST", headers: h, body: bytes },
		{ incoming: { socket: { remoteAddress: "203.0.113.1" } } },
	);
	const text = await res.text();
	let body: unknown = null;
	try {
		body = text === "" ? null : JSON.parse(text);
	} catch {
		body = text;
	}
	return { status: res.status, body, text };
}
