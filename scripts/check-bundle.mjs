// Fails when the JavaScript the web app loads at startup exceeds 250 KB gzip.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const LIMIT = 256_000;
const dist = join(dirname(fileURLToPath(import.meta.url)), "../apps/web/dist");

let html;
try {
	html = readFileSync(join(dist, "index.html"), "utf8");
} catch {
	console.error("apps/web/dist/index.html not found. Run `pnpm build` first.");
	process.exit(1);
}

const tags = html.match(/<(?:script|link)\b[^>]*>/gi) ?? [];
const attr = (tag, name) =>
	tag.match(new RegExp(`\\s${name}=["']([^"']+)["']`, "i"))?.[1];

const js = new Set();
const css = new Set();
for (const tag of tags) {
	const isScript = /^<script/i.test(tag);
	const src = isScript ? attr(tag, "src") : attr(tag, "href");
	if (!src) continue;
	const rel = attr(tag, "rel");
	if (isScript && attr(tag, "type") === "module") js.add(src);
	else if (!isScript && rel === "modulepreload") js.add(src);
	else if (!isScript && rel === "stylesheet") css.add(src);
}

const gzipSize = (src) =>
	gzipSync(readFileSync(join(dist, src.replace(/^\//, "")), { flag: "r" }), {
		level: 9,
	}).length;
const kb = (n) => `${(n / 1000).toFixed(1)} KB`;

let total = 0;
console.log("Initial JavaScript (gzip):");
for (const src of [...js].sort()) {
	const size = gzipSize(src);
	total += size;
	console.log(`  ${kb(size).padStart(10)}  ${src}`);
}
console.log(`  ${kb(total).padStart(10)}  total (limit ${kb(LIMIT)})`);

const cssTotal = [...css].reduce((sum, src) => sum + gzipSize(src), 0);
console.log(`Initial CSS (gzip, informational): ${kb(cssTotal)}`);

if (js.size === 0) {
	console.error("No scripts found in index.html; the check cannot run.");
	process.exit(1);
}
if (total > LIMIT) {
	console.error(
		`Initial JavaScript is over the budget by ${kb(total - LIMIT)}.`,
	);
	process.exit(1);
}
