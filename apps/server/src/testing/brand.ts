import type { TestApp, TestClient } from "./client";

/**
 * The smallest PNG a brand upload takes: its signature and an IHDR that says 64 × 64 (the size is
 * read from the header and capped; nothing decodes the pixels).
 */
export const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
	0x52, 0, 0, 0, 64, 0, 0, 0, 64, 8, 6, 0, 0, 0, 0, 0, 0, 0,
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

/** The smallest GIF a loading-animation upload takes: a GIF89a header (64 × 64) and its trailer. */
export const GIF = new Uint8Array([
	0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 64, 0, 64, 0, 0, 0, 0, 0x3b,
]);
