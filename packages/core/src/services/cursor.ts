// base64url by hand: core can rely on no platform base64 helper. Cursor
// text is ASCII (ranks and ids), so one character is one byte.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function toBase64Url(text: string): string {
	let out = "";
	for (let i = 0; i < text.length; i += 3) {
		const a = text.charCodeAt(i);
		const b = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
		const c = i + 2 < text.length ? text.charCodeAt(i + 2) : 0;
		const n = (a << 16) | (b << 8) | c;
		out += B64[(n >> 18) & 63];
		out += B64[(n >> 12) & 63];
		if (i + 1 < text.length) out += B64[(n >> 6) & 63];
		if (i + 2 < text.length) out += B64[n & 63];
	}
	return out;
}

export function fromBase64Url(encoded: string): string {
	let out = "";
	let bits = 0;
	let acc = 0;
	for (const ch of encoded) {
		const v = B64.indexOf(ch);
		if (v < 0) throw new Error("not base64url");
		acc = (acc << 6) | v;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out += String.fromCharCode((acc >> bits) & 255);
		}
	}
	return out;
}
