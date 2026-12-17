/*
 * The smallest images whose header says their size (what `imageSize` reads before a brand image
 * is stored): nothing here decodes, so the pixels are left out. `size` pads with zeros to weigh
 * that many bytes.
 */

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const be32 = (n: number) => [
	(n >>> 24) & 0xff,
	(n >>> 16) & 0xff,
	(n >>> 8) & 0xff,
	n & 0xff,
];
const pad = (head: number[], size: number) => {
	const data = new Uint8Array(Math.max(size, head.length));
	data.set(head);
	return data;
};

/** A PNG's signature and IHDR chunk: `width` × `height`, 8-bit RGBA. */
export const pngImage = (width = 64, height = 64, size = 0) =>
	pad(
		[
			...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
			...be32(13),
			...ascii("IHDR"),
			...be32(width),
			...be32(height),
			...[8, 6, 0, 0, 0],
			...[0, 0, 0, 0],
		],
		size,
	);

/** A baseline JPEG's start and frame header (SOF0): `width` × `height`, three components. */
export const jpegImage = (width = 64, height = 64) =>
	new Uint8Array([
		...[0xff, 0xd8, 0xff, 0xc0, 0, 17, 8],
		(height >>> 8) & 0xff,
		height & 0xff,
		(width >>> 8) & 0xff,
		width & 0xff,
		...[3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1],
		...[0xff, 0xda],
	]);

/** An extended WebP (VP8X) whose canvas is `width` × `height`. */
export const webpImage = (width = 64, height = 64) => {
	const le24 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff];
	return new Uint8Array([
		...ascii("RIFF"),
		...[22, 0, 0, 0],
		...ascii("WEBP"),
		...ascii("VP8X"),
		...[10, 0, 0, 0],
		...[0, 0, 0, 0],
		...le24(width - 1),
		...le24(height - 1),
	]);
};

/** A GIF89a's header (logical screen `width` × `height`, no color table) and its trailer. */
export const gifImage = (width = 64, height = 64, size = 0) =>
	pad(
		[
			...ascii("GIF89a"),
			width & 0xff,
			(width >>> 8) & 0xff,
			height & 0xff,
			(height >>> 8) & 0xff,
			...[0, 0, 0],
			0x3b,
		],
		size,
	);
