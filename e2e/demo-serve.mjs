// Serves the built demo (apps/demo/dist) the way its host does: files as they
// are, with the headers of its `_headers` (the CSP among them), and for any
// other path what its `_redirects` says (index.html for the app's routes).
//   node e2e/demo-serve.mjs <port>
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const port = Number(process.argv[2]);
if (!port) {
	console.error("Usage: node e2e/demo-serve.mjs <port>");
	process.exit(2);
}
const dist = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../apps/demo/dist",
);
const TYPES = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".svg": "image/svg+xml",
	".wasm": "application/wasm",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".gz": "application/gzip",
	".txt": "text/plain; charset=utf-8",
};

const lines = async (name) =>
	(await readFile(join(dist, name), "utf8"))
		.split("\n")
		.filter((line) => line.trim() !== "" && !line.startsWith("#"));

/** `/assets/*` matches by prefix; anything else must be the path itself. */
const matches = (pattern, pathname) =>
	pattern.endsWith("*")
		? pathname.startsWith(pattern.slice(0, -1))
		: pathname === pattern;

/** `_headers`: a path pattern, then its indented `Name: value` lines. */
const headerRules = [];
for (const line of await lines("_headers")) {
	if (!/^\s/.test(line))
		headerRules.push({ pattern: line.trim(), headers: {} });
	else {
		const at = line.indexOf(":");
		headerRules.at(-1).headers[line.slice(0, at).trim().toLowerCase()] = line
			.slice(at + 1)
			.trim();
	}
}
/** `_redirects`: `<pattern> <target> <status>`, first match wins, files first. */
const redirects = (await lines("_redirects")).map((line) => {
	const [pattern, target, status] = line.trim().split(/\s+/);
	return { pattern, target, status: Number(status) };
});

async function fileFor(pathname) {
	const path = normalize(join(dist, decodeURIComponent(pathname)));
	if (!path.startsWith(dist)) return null;
	try {
		return (await stat(path)).isFile() ? path : null;
	} catch {
		return null;
	}
}

createServer(async (req, res) => {
	const { pathname } = new URL(req.url ?? "/", "http://localhost");
	let path = await fileFor(pathname);
	let status = 200;
	if (!path) {
		const rule = redirects.find((r) => matches(r.pattern, pathname));
		path = rule && (await fileFor(rule.target));
		status = rule?.status ?? 404;
	}
	try {
		const body = await readFile(path);
		res.writeHead(status, {
			"content-type": TYPES[extname(path)] ?? "application/octet-stream",
			"cache-control": "no-cache",
			...Object.assign(
				{},
				...headerRules
					.filter((r) => matches(r.pattern, pathname))
					.map((r) => r.headers),
			),
		});
		res.end(body);
	} catch {
		res.writeHead(404).end();
	}
}).listen(port, "127.0.0.1");
