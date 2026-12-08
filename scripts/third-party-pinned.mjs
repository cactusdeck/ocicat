// The packages that ship no license file of their own: the standard text of the license their
// package.json declares, with a copyright line from the package itself. Pinned by version, so a
// new version is looked at again (it may ship a file, or change its license).
import { readFileSync } from "node:fs";

const MIT = `MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const ISC = `ISC License

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.`;

const UNLICENSE = `This is free and unencumbered software released into the public domain.

Anyone is free to copy, modify, publish, use, compile, sell, or
distribute this software, either in source code form or as a compiled
binary, for any purpose, commercial or non-commercial, and by any
means.

In jurisdictions that recognize copyright laws, the author or authors
of this software dedicate any and all copyright interest in the
software to the public domain. We make this dedication for the benefit
of the public at large and to the detriment of our heirs and
successors. We intend this dedication to be an overt act of
relinquishment in perpetuity of all present and future rights to this
software under copyright law.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS BE LIABLE FOR ANY CLAIM, DAMAGES OR
OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.

For more information, please refer to <https://unlicense.org>`;

const APACHE = readFileSync(
	new URL("./license-texts/apache-2.0.txt", import.meta.url),
	"utf8",
).trimEnd();

const pin = (version, license, copyright, text) => ({
	version,
	license,
	copyright,
	text,
});

const CLIENT_TS =
	"Copyright (c) the authors of libsql-client-ts (https://github.com/tursodatabase/libsql-client-ts)";

// libsql's native binaries, one per platform: the copyright of `libsql`'s own LICENSE.
const NATIVE = Object.fromEntries(
	[
		"darwin-arm64",
		"darwin-x64",
		"linux-arm-gnueabihf",
		"linux-arm-musleabihf",
		"linux-arm64-gnu",
		"linux-arm64-musl",
		"linux-x64-gnu",
		"linux-x64-musl",
		"win32-x64-msvc",
	].map((platform) => [
		`@libsql/${platform}`,
		pin(
			"0.5.29",
			"MIT",
			"Copyright (c) 2017 Joshua Wise\nCopyright (c) 2023 Pekka Enberg",
			MIT,
		),
	]),
);

export const PINNED = {
	"@libsql/client": pin("0.18.0", "MIT", CLIENT_TS, MIT),
	"@libsql/core": pin("0.18.0", "MIT", CLIENT_TS, MIT),
	"@libsql/isomorphic-ws": pin(
		"0.1.5",
		"MIT",
		"Copyright (c) the authors of isomorphic-ts (https://github.com/libsql/isomorphic-ts)",
		MIT,
	),
	...NATIVE,
	"drizzle-orm": pin(
		"0.45.4",
		"Apache-2.0",
		"Copyright (c) Drizzle Team",
		APACHE,
	),
	postgres: pin("3.4.9", "Unlicense", "By Rasmus Porsager", UNLICENSE),
	// In the in-browser demo only (apps/demo); SQLite itself is in the public domain.
	"@sqlite.org/sqlite-wasm": pin(
		"3.54.1-build1",
		"Apache-2.0",
		"Copyright (c) the authors of sqlite-wasm (https://github.com/sqlite/sqlite-wasm)",
		APACHE,
	),
	"promise-limit": pin("2.7.0", "ISC", "Copyright (c) Tim Macfarlane", ISC),
	"react-remove-scroll-bar": pin(
		"2.3.8",
		"MIT",
		"Copyright (c) Anton Korzunov",
		MIT,
	),
};
