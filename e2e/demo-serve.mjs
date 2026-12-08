// Serves the built demo (apps/demo/dist) the way its host does: files as they
// are, and index.html for any other path (the app's own routes).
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
	".sqlite": "application/octet-stream",
	".txt": "text/plain; charset=utf-8",
};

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
	const path = (await fileFor(pathname)) ?? join(dist, "index.html");
	try {
		const body = await readFile(path);
		res.writeHead(200, {
			"content-type": TYPES[extname(path)] ?? "application/octet-stream",
			"cache-control": "no-cache",
		});
		res.end(body);
	} catch {
		res.writeHead(404).end();
	}
}).listen(port, "127.0.0.1");
