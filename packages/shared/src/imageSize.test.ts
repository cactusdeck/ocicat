import { describe, expect, it } from "vitest";
import { imageSize } from "./imageSize";

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const be32 = (n: number) => [
	(n >>> 24) & 0xff,
	(n >>> 16) & 0xff,
	(n >>> 8) & 0xff,
	n & 0xff,
];
const be16 = (n: number) => [(n >>> 8) & 0xff, n & 0xff];
const le16 = (n: number) => [n & 0xff, (n >>> 8) & 0xff];
const le24 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff];

/** A PNG's signature and IHDR chunk (what a browser reads first), no pixels. */
const pngHeader = (width: number, height: number) =>
	new Uint8Array([
		0x89,
		0x50,
		0x4e,
		0x47,
		0x0d,
		0x0a,
		0x1a,
		0x0a,
		...be32(13),
		...ascii("IHDR"),
		...be32(width),
		...be32(height),
		8,
		6,
		0,
		0,
		0,
		0,
		0,
		0,
		0,
	]);

/** A JPEG with an APP0 segment, a comment and then the frame header `sof` (0xc0 baseline, 0xc2 progressive). */
const jpegHeader = (width: number, height: number, sof = 0xc0) =>
	new Uint8Array([
		0xff,
		0xd8,
		0xff,
		0xe0,
		...be16(16),
		...ascii("JFIF"),
		0,
		1,
		1,
		0,
		0,
		1,
		0,
		1,
		0,
		0,
		0xff,
		0xfe,
		...be16(7),
		...ascii("word"),
		0,
		0xff,
		sof,
		...be16(17),
		8,
		...be16(height),
		...be16(width),
		3,
		1,
		0x22,
		0,
		2,
		0x11,
		1,
		3,
		0x11,
		1,
		0xff,
		0xda,
	]);

const riff = (chunk: string, body: number[]) =>
	new Uint8Array([
		...ascii("RIFF"),
		...le16(body.length + 12),
		0,
		0,
		...ascii("WEBP"),
		...ascii(chunk),
		...le16(body.length),
		0,
		0,
		...body,
	]);
const webpLossy = (width: number, height: number) =>
	riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height)]);
const webpLossless = (width: number, height: number) => {
	const bits = (width - 1) | ((height - 1) << 14);
	return riff("VP8L", [
		0x2f,
		bits & 0xff,
		(bits >>> 8) & 0xff,
		(bits >>> 16) & 0xff,
		(bits >>> 24) & 0xff,
	]);
};
const webpExtended = (width: number, height: number) =>
	riff("VP8X", [0x10, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)]);

describe("imageSize: width and height from the header, without decoding", () => {
	it.each([
		["a PNG", pngHeader(640, 480), { width: 640, height: 480 }],
		[
			"a huge PNG",
			pngHeader(30_000, 30_000),
			{ width: 30_000, height: 30_000 },
		],
		["a baseline JPEG", jpegHeader(1920, 1080), { width: 1920, height: 1080 }],
		[
			"a progressive JPEG",
			jpegHeader(8001, 20, 0xc2),
			{ width: 8001, height: 20 },
		],
		["a lossy WebP", webpLossy(1024, 768), { width: 1024, height: 768 }],
		["a lossless WebP", webpLossless(16_383, 2), { width: 16_383, height: 2 }],
		[
			"an extended WebP",
			webpExtended(16_777_216, 9000),
			{ width: 16_777_216, height: 9000 },
		],
	])("reads %s", (_name, data, size) => {
		expect(imageSize(data)).toEqual(size);
	});

	it.each([
		["a PNG cut before its IHDR", pngHeader(10, 10).slice(0, 20)],
		["a JPEG without a frame header", jpegHeader(10, 10).slice(0, 30)],
		["a WebP with an unknown chunk", riff("ABCD", [1, 2, 3, 4, 5, 6, 7, 8])],
		[
			"a GIF cut before its screen size",
			new Uint8Array(ascii("GIF89a\u0001\u0000\u0001")),
		],
		["nothing", new Uint8Array()],
	])("says it cannot tell for %s", (_name, data) => {
		expect(imageSize(data)).toBeNull();
	});

	it("skips stray bytes between JPEG segments, as decoders do", () => {
		const clean = jpegHeader(30_000, 30_000);
		// A 00 right after APP0 (4 + 16 bytes): libjpeg warns and goes on to the next marker.
		const data = new Uint8Array([
			...clean.slice(0, 20),
			0x00,
			0x13,
			...clean.slice(20),
		]);
		expect(imageSize(data)).toEqual({ width: 30_000, height: 30_000 });
	});

	it("reads a WebP whose bitstream comes without its chunk header", () => {
		const lossy = webpLossy(12_000, 300);
		const rawLossy = new Uint8Array([
			...lossy.slice(0, 12),
			...lossy.slice(20),
		]);
		expect(imageSize(rawLossy)).toEqual({ width: 12_000, height: 300 });
		const lossless = webpLossless(9000, 9000);
		const rawLossless = new Uint8Array([
			...lossless.slice(0, 12),
			...lossless.slice(20),
		]);
		expect(imageSize(rawLossless)).toEqual({ width: 9000, height: 9000 });
	});

	it("does not loop on a JPEG segment whose length is zero", () => {
		const data = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 0, 0xff, 0xc0]);
		expect(imageSize(data)).toBeNull();
	});

	it("reads a GIF's logical screen size", () => {
		for (const version of ["GIF87a", "GIF89a"])
			expect(
				imageSize(new Uint8Array([...ascii(version), 0x40, 0x01, 0xf0, 0x00])),
			).toEqual({ width: 320, height: 240 });
	});

	it("refuses a truncated GIF header", () => {
		expect(imageSize(new Uint8Array(ascii("GIF89a@\u0001\u00f0")))).toBeNull();
		expect(imageSize(new Uint8Array(ascii("GIF8")))).toBeNull();
	});

	it("counts a GIF frame that reaches past the logical screen, as browsers grow the canvas to it", () => {
		const header = [...ascii("GIF89a"), ...le16(10), ...le16(10), 0x80, 0, 0];
		const globalColors = new Array(6).fill(0);
		const control = [0x21, 0xf9, 4, 0, 10, 0, 0, 0];
		const frame = [0x2c, ...le16(5), ...le16(0), ...le16(9000), ...le16(20), 0];
		const data = new Uint8Array([
			...header,
			...globalColors,
			...control,
			...frame,
			2,
			1,
			0,
			0,
			0x3b,
		]);
		expect(imageSize(data)).toEqual({ width: 9005, height: 20 });
	});
});
