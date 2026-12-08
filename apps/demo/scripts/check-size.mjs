// `node apps/demo/scripts/check-size.mjs [dist]`: the demo's first visit stays
// within its budget, gzip-compressed: the page, its scripts and styles, the
// worker, SQLite's WebAssembly and one seed. It counts every script and style
// the page could load (lazy routes too), so the first visit is never more than
// this; fonts count once (woff2: a browser that reads it never fetches the
// woff fallback), and the larger of the two seeds counts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/** 2.5 MB: the budget with SQLite compiled to WebAssembly (plan, Task 2). */
export const BUDGET_BYTES = 2.5 * 1024 * 1024;

const COUNTED = new Set([
	".html",
	".js",
	".css",
	".wasm",
	".woff2",
	".svg",
	".json",
]);

function files(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? files(path) : [path];
	});
}

const gzipped = (path) => gzipSync(readFileSync(path), { level: 9 }).byteLength;

/** What the first visit can download, by file, gzip-compressed. */
export function firstVisit(dist) {
	const all = files(dist);
	const counted = all
		.filter((path) => COUNTED.has(extname(path)))
		.map((path) => [relative(dist, path), gzipped(path)]);
	// Already gzip-compressed: what travels is the file itself.
	const seeds = all
		.filter((path) => path.endsWith(".sqlite.gz"))
		.map((path) => [relative(dist, path), statSync(path).size])
		.sort((a, b) => b[1] - a[1]);
	if (seeds.length === 0)
		throw new Error(`no seed in ${dist}: run pnpm demo:build`);
	return [...counted, seeds[0]];
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const dist = resolve(
		process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "../dist"),
	);
	const list = firstVisit(dist);
	const total = list.reduce((sum, [, size]) => sum + size, 0);
	const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
	for (const [name, size] of list.sort((a, b) => b[1] - a[1]).slice(0, 8))
		console.log(`  ${kb(size).padStart(8)}  ${name}`);
	console.log(
		`First visit: ${kb(total)} gzip of ${kb(BUDGET_BYTES)} (${list.length} files).`,
	);
	if (total > BUDGET_BYTES) {
		console.error("The demo's first visit is over its budget.");
		process.exitCode = 1;
	}
}
