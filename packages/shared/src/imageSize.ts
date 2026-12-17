/**
 * The width and height an image's header declares (PNG IHDR, JPEG SOFn, WebP VP8/VP8L/VP8X, also
 * a bare VP8/VP8L bitstream, GIF logical screen and frames), read without decoding anything, or `null` when it cannot be read:
 * the caller then refuses the file, since a decoder may be more lenient than this reader. A 2 MB
 * file may declare a picture of billions of pixels that a visitor's browser would try to decode:
 * the caller caps what it accepts by these numbers.
 */
export function imageSize(
	data: Uint8Array,
): { width: number; height: number } | null {
	return png(data) ?? jpeg(data) ?? webp(data) ?? gif(data);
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
		// A stray byte between segments: decoders warn and look for the next marker, so do we.
		if (data[at] !== 0xff) {
			at += 1;
			continue;
		}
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
	if (data.length < 17 || tag(data, 0) !== "RIFF" || tag(data, 8) !== "WEBP")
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
			return rawBitstream(data, 12);
	}
}

/**
 * A bitstream right after "WEBP", without its chunk header: libwebp still decodes it, so its
 * size counts too (VP8: frame tag, start code 9d 01 2a, 14-bit sizes; VP8L: 0x2f, then the sizes).
 */
function rawBitstream(data: Uint8Array, at: number) {
	const v = view(data);
	if (
		data.length >= at + 10 &&
		data[at + 3] === 0x9d &&
		data[at + 4] === 0x01 &&
		data[at + 5] === 0x2a
	)
		return {
			width: v.getUint16(at + 6, true) & 0x3fff,
			height: v.getUint16(at + 8, true) & 0x3fff,
		};
	if (data.length >= at + 5 && data[at] === 0x2f) {
		const bits = v.getUint32(at + 1, true);
		return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
	}
	return null;
}

/**
 * The logical screen (bytes 6-9, little-endian), grown to every frame that reaches past it:
 * browsers enlarge the canvas to the first frame, so its offset and size count as much as the
 * screen's. The blocks are walked as a decoder would; where the walk cannot go on (truncated, an
 * unknown block), the frames after it are not drawn either.
 */
function gif(data: Uint8Array) {
	const signature =
		tag(data, 0) + String.fromCharCode(data[4] ?? 0, data[5] ?? 0);
	if ((signature !== "GIF87a" && signature !== "GIF89a") || data.length < 10)
		return null;
	const v = view(data);
	let width = v.getUint16(6, true);
	let height = v.getUint16(8, true);
	const colorTable = (packed: number) =>
		packed & 0x80 ? 3 * 2 ** ((packed & 0x07) + 1) : 0;
	/** Past a chain of data sub-blocks (a length byte, that many bytes, until a zero length). */
	const skipSubBlocks = (from: number) => {
		let at = from;
		while (at < data.length) {
			const length = data[at] ?? 0;
			at += 1;
			if (length === 0) return at;
			at += length;
		}
		return null;
	};
	let at: number | null = 13 + colorTable(data[10] ?? 0);
	while (at !== null && at < data.length) {
		const block = data[at];
		if (block === 0x21) at = skipSubBlocks(at + 2);
		else if (block === 0x2c) {
			if (at + 10 > data.length) break;
			const right = v.getUint16(at + 1, true) + v.getUint16(at + 5, true);
			const bottom = v.getUint16(at + 3, true) + v.getUint16(at + 7, true);
			width = Math.max(width, right);
			height = Math.max(height, bottom);
			// Local color table, then the LZW minimum code size and the image data.
			at = skipSubBlocks(at + 10 + colorTable(data[at + 9] ?? 0) + 1);
		} else break;
	}
	return { width, height };
}
