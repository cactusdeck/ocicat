import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { PRODUCT } from "../../scripts/product.mjs";

// The demo is the web app as it is, served by the real server and core inside a
// Service Worker. Two builds share this file: the page (`vite build`: the web
// app plus the demo's start-up) and the worker (`vite build --mode sw`: one
// classic script, `sw.js`, at the root so its scope is the whole site).

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, "../web");
const shims = join(here, "src/shims");

/**
 * What the seed is made from: a browser's saved copy made from another version
 * of it (or of the format below) is dropped, so returning visitors get the new
 * studio.
 */
function seedVersion(): string {
	const hash = createHash("sha256").update("format-2");
	for (const file of ["build-seed.mjs", "seed-text.en.mjs", "seed-text.es.mjs"])
		hash.update(readFileSync(join(here, "scripts", file)));
	return hash.digest("hex").slice(0, 16);
}

/**
 * The web modules the demo replaces, and with what (at most three): the live
 * connection goes to the worker instead of a WebSocket, and two settings
 * pages say they do not work here. Nothing else of the web app changes.
 */
const WEB_REPLACEMENTS: Record<string, string> = {
	[join(web, "src/realtime/client.ts")]: join(here, "src/realtimeClient.ts"),
	// What the demo cannot do says so: there is no mail server and no GitHub.
	[join(web, "src/features/admin/MailPage.tsx")]: join(
		here,
		"src/web/MailPage.tsx",
	),
	[join(web, "src/features/settings/GithubPage.tsx")]: join(
		here,
		"src/web/GithubPage.tsx",
	),
};

function replaceWebModules(): Plugin {
	return {
		name: "demo-web-replacements",
		enforce: "pre",
		async resolveId(source, importer, options) {
			if (!importer || Object.values(WEB_REPLACEMENTS).includes(importer))
				return null;
			const resolved = await this.resolve(source, importer, {
				...options,
				skipSelf: true,
			});
			const replacement = resolved && WEB_REPLACEMENTS[resolved.id];
			return replacement ?? null;
		},
	};
}

const SHIM_PREFIX = "\0demo-node:";
const IMPLEMENTED: Record<string, { from: string; names: string[] }> = {
	crypto: {
		from: join(shims, "node-crypto.ts"),
		names: [
			"randomBytes",
			"randomUUID",
			"createHash",
			"createHmac",
			"timingSafeEqual",
		],
	},
	buffer: { from: join(shims, "node-buffer.ts"), names: ["Buffer"] },
	util: { from: join(shims, "node-util.ts"), names: ["promisify"] },
	os: { from: join(shims, "node-os.ts"), names: ["networkInterfaces"] },
};

/**
 * Every Node module the server's code imports becomes a module with the same
 * names: the few the demo implements (`node-crypto.ts`, the `buffer`
 * package), and functions that throw for the rest (`node-empty.ts`).
 */
function nodeShims(): Plugin {
	const builtins = new Set(builtinModules);
	return {
		name: "demo-node-shims",
		enforce: "pre",
		resolveId(source) {
			const prefixed = source.startsWith("node:");
			const name = prefixed ? source.slice(5) : source;
			// A bare `buffer` is the npm package (it stands in for `node:buffer`).
			if (!builtins.has(name) || (!prefixed && name === "buffer")) return null;
			return `${SHIM_PREFIX}${name}`;
		},
		async load(id) {
			if (!id.startsWith(SHIM_PREFIX)) return null;
			const name = id.slice(SHIM_PREFIX.length);
			const real = (await import(`node:${name}`)) as Record<string, unknown>;
			const implemented = IMPLEMENTED[name];
			const done = new Set(implemented?.names ?? []);
			const names = Object.keys(real).filter(
				(n) => n !== "default" && /^[A-Za-z_$][\w$]*$/.test(n),
			);
			const lines = [
				`import { unavailable } from ${JSON.stringify(join(shims, "node-empty.ts"))};`,
			];
			if (implemented)
				lines.push(
					`import { ${implemented.names.join(", ")} } from ${JSON.stringify(implemented.from)};`,
					`export { ${implemented.names.join(", ")} };`,
				);
			for (const n of names)
				if (!done.has(n))
					lines.push(
						`export const ${n} = unavailable(${JSON.stringify(`node:${name}`)}, ${JSON.stringify(n)});`,
					);
			lines.push(
				`export default { ${[...new Set([...done, ...names])].join(", ")} };`,
			);
			return lines.join("\n");
		},
	};
}

/** The web app's public files (favicon, theme start-up script) go out with the demo's page. */
function webPublicFiles(): Plugin {
	const dir = join(web, "public");
	return {
		name: "demo-web-public",
		apply: "build",
		generateBundle() {
			for (const fileName of readdirSync(dir))
				this.emitFile({
					type: "asset",
					fileName,
					source: readFileSync(join(dir, fileName)),
				});
		},
	};
}

/** The product's name in index.html (`%PRODUCT_NAME%`), from its one constant. */
function productName(): Plugin {
	return {
		name: "demo-product-name",
		transformIndexHtml: (html) =>
			html.replaceAll("%PRODUCT_NAME%", PRODUCT.name),
	};
}

/**
 * SQLite's package also ships a worker and an OPFS helper the demo never
 * loads (it keeps its database in memory and saves it to IndexedDB): they are
 * left out of the site.
 */
function withoutUnusedSqliteFiles(): Plugin {
	return {
		name: "demo-without-unused-sqlite-files",
		generateBundle(_options, bundle) {
			for (const name of Object.keys(bundle))
				if (/sqlite3-(?:worker1|opfs-async-proxy)-/.test(name))
					delete bundle[name];
		},
	};
}

export default defineConfig(({ mode }) => {
	const common = {
		root: here,
		plugins: [
			nodeShims(),
			replaceWebModules(),
			react(),
			withoutUnusedSqliteFiles(),
		],
		resolve: {
			// One copy of each, whichever workspace package imports it.
			dedupe: ["drizzle-orm", "hono", "zod", "react", "react-dom"],
		},
		define: { "process.env.NODE_ENV": JSON.stringify("production") },
	};
	if (mode === "sw")
		return {
			...common,
			define: {
				...common.define,
				__SEED_VERSION__: JSON.stringify(seedVersion()),
			},
			publicDir: false as const,
			build: {
				// One script by design: a worker is loaded whole.
				chunkSizeWarningLimit: 2000,
				target: "es2022",
				outDir: "dist",
				emptyOutDir: false,
				copyPublicDir: false,
				rolldownOptions: {
					input: join(here, "src/sw.ts"),
					// A classic script has no `import.meta`: SQLite's loader asks for
					// it only to find files the worker never loads (the `.wasm`
					// comes through `locateFile`, see db.ts).
					transform: { define: { "import.meta.url": "self.location.href" } },
					output: {
						format: "iife" as const,
						entryFileNames: "sw.js",
						inlineDynamicImports: true,
					},
				},
			},
		};
	return {
		...common,
		plugins: [...common.plugins, webPublicFiles(), productName()],
		build: { target: "es2022", outDir: "dist", emptyOutDir: true },
	};
});
