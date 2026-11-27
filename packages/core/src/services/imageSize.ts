/**
 * The width and height an image's header declares (PNG IHDR, JPEG SOFn, WebP VP8/VP8L/VP8X),
 * read without decoding anything, or `null` when the header does not say (a browser could not
 * draw such a file either). A 2 MB file may declare a picture of billions of pixels that a
 * visitor's browser would try to decode: the caller caps what it accepts by these numbers.
 */
export function imageSize(
	data: Uint8Array,
): { width: number; height: number } | null {
	return png(data) ?? jpeg(data) ?? webp(data);
}

const view = (data: Uint8Array) =>
	new DataView(data.buffer, data.byteOffset, data.byteLength);
const tag = (data: Uint8Array, at: number) =>
	String.fromCharCode(...data.subarray(at, at + 4));

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The IHDR chunk comes first, right after the signature. */
function png(data: Uint8Array) {
	if (data.length < 24 || PNG_SIGNATURE.some((b, i) => data[i] !== b))
		return null;
	if (tag(data, 12) !== "IHDR") return null;
	const v = view(data);
	return { width: v.getUint32(16), height: v.getUint32(20) };
}

/** Frame headers: SOF0–SOF15 except DHT (c4), JPG (c8) and DAC (cc). */
const isFrame = (marker: number) =>
	marker >= 0xc0 &&
	marker <= 0xcf &&
	marker !== 0xc4 &&
	marker !== 0xc8 &&
	marker !== 0xcc;

/** Walks the segments before the first frame header; stops at the image data. */
function jpeg(data: Uint8Array) {
	if (data[0] !== 0xff || data[1] !== 0xd8) return null;
	const v = view(data);
	let at = 2;
	while (at + 4 <= data.length) {
		if (data[at] !== 0xff) return null;
		const marker = data[at + 1] ?? 0;
		// Fill bytes before a marker.
		if (marker === 0xff) {
			at += 1;
			continue;
		}
		// Markers without a length.
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
			at += 2;
			continue;
		}
		// Start of scan or end of image: no frame header came first.
		if (marker === 0xda || marker === 0xd9) return null;
		const length = v.getUint16(at + 2);
		if (length < 2) return null;
		if (isFrame(marker)) {
			if (at + 9 > data.length) return null;
			return { width: v.getUint16(at + 7), height: v.getUint16(at + 5) };
		}
		at += 2 + length;
	}
	return null;
}

/** The first chunk after "RIFF....WEBP" says which bitstream it is and where its size lies. */
function webp(data: Uint8Array) {
	if (data.length < 20 || tag(data, 0) !== "RIFF" || tag(data, 8) !== "WEBP")
		return null;
	const v = view(data);
	const le24 = (at: number) =>
		(data[at] ?? 0) | ((data[at + 1] ?? 0) << 8) | ((data[at + 2] ?? 0) << 16);
	switch (tag(data, 12)) {
		case "VP8 ":
			// Frame tag (3 bytes), start code 9d 01 2a, then 14-bit sizes.
			if (
				data.length < 30 ||
				data[23] !== 0x9d ||
				data[24] !== 0x01 ||
				data[25] !== 0x2a
			)
				return null;
			return {
				width: v.getUint16(26, true) & 0x3fff,
				height: v.getUint16(28, true) & 0x3fff,
			};
		case "VP8L": {
			if (data.length < 25 || data[20] !== 0x2f) return null;
			const bits = v.getUint32(21, true);
			return {
				width: (bits & 0x3fff) + 1,
				height: ((bits >>> 14) & 0x3fff) + 1,
			};
		}
		case "VP8X":
			if (data.length < 30) return null;
			return { width: le24(24) + 1, height: le24(27) + 1 };
		default:
			return null;
	}
}
