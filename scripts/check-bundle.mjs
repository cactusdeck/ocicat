// Fails when the JavaScript the web app loads at startup exceeds 250 KB gzip or the baseline
// ceiling (EXPECTED), or contains code that must only load with its own screen (see LAZY_ONLY).
// Usage: check-bundle.mjs [dist-dir]
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const LIMIT = 256_000;
/**
 * A ratchet under the budget: plan 06 left the initial JS at ~172 KB. Dropping or widening
 * `sideEffects` in packages/shared/package.json alone adds ~33 KB and would still pass LIMIT.
 * Raise it on purpose when a change is meant to grow the initial JS.
 */
const EXPECTED = 185_000;
const dist =
	process.argv[2] ??
	join(dirname(fileURLToPath(import.meta.url)), "../apps/web/dist");

/**
 * Libraries that belong to one lazy chunk. A minifier drops package names, so each is told by
 * strings its code keeps. If any of them shows up in a chunk `index.html` loads at startup, the
 * library has leaked into the initial JavaScript.
 */
const LAZY_ONLY = [
	{
		name: "@dnd-kit (drag and drop belongs to the board chunk)",
		markers: ["@dnd-kit", "DndDescribedBy", "DndLiveRegion"],
	},
	{
		// The component names are minified away and the chunk's file name is in the entry's preload
		// list, so the marker is a string only the palette's chunk contains (CommandPalette.tsx).
		name: "the command palette (⌘K belongs to its own chunk, loaded at first use)",
		markers: ["ocicat-command-palette"],
	},
	{
		// `resolveTheme` and friends (shared/src/theme: OKLCH math and contrast search) run only in
		// the appearance settings, which load by route; the app paints the server's colors with
		// `themeToCss`, which does not import the engine. The marker is the text of its error messages.
		name: "the theme engine (it belongs to the appearance settings chunk)",
		markers: ["ocicat-theme-engine"],
	},
	{
		// The inbox page loads by route; the sidebar's badge (in the entry) must not drag it in.
		name: "the inbox page (/inbox belongs to its own chunk)",
		markers: ["ocicat-inbox-page"],
	},
	{
		// Administration → License loads by route; its tab in the admin frame must not drag it in.
		name: "the license page (/admin/license belongs to its own chunk)",
		markers: ["ocicat-license-page"],
	},
	{
		// The project's calendar loads by route; its tab in the project frame must not drag it in.
		name: "the calendar page (/p/:key/calendar belongs to its own chunk)",
		markers: ["ocicat-calendar-page"],
	},
	{
		// The read-only board behind a public link loads by route (no session, no shell).
		name: "the public board page (/public/:token belongs to its own chunk)",
		markers: ["ocicat-public-board"],
	},
	{
		// TipTap and the Markdown codec load when a description is edited (features/tasks/editor/load.ts).
		// The chunk marker is in RichEditor.tsx; "ProseMirror" is a string TipTap's code keeps.
		name: "the description editor (TipTap belongs to its own chunk, loaded when a description is edited)",
		markers: ["ocicat-description-editor", "ProseMirror"],
	},
	{
		// Fetched only when /instance names an extension's chunk: without one, nothing of it loads.
		name: "the extensions loader (loaded only when an extension brings a web chunk)",
		markers: ["ocicat-extensions-loader"],
	},
	...[
		{
			// The frame of an extension's layout (filter, lookups, panel): fetched when one opens.
			name: "the frame of an extension's project views (loaded when one opens)",
			markers: ["ocicat-extension-views"],
		},
		{
			// It travels with each page that shows it (list, board, cycle, an extension's layout).
			name: "the filter bar (it belongs to the pages that show it)",
			markers: ["ocicat-filter-bar"],
		},
		{
			// The side panel of a task, with the pages that open it.
			name: "the task panel (it belongs to the pages that open it)",
			markers: ["ocicat-task-peek"],
		},
	].map((lib) => ({ ...lib, notFromLoader: true })),
];

/** The marker of the loader's chunk: what it imports statically loads with every extension. */
const LOADER_MARKER = "ocicat-extensions-loader";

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
	// Only what the build emitted: `/theme.css` and the like are served by the server, not built.
	else if (!isScript && rel === "stylesheet" && src.startsWith("/assets/"))
		css.add(src);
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
console.log(
	`  ${kb(total).padStart(10)}  total (limit ${kb(LIMIT)}, baseline ceiling ${kb(EXPECTED)})`,
);

const cssTotal = [...css].reduce((sum, src) => sum + gzipSize(src), 0);
console.log(`Initial CSS (gzip, informational): ${kb(cssTotal)}`);

if (js.size === 0) {
	console.error("No scripts found in index.html; the check cannot run.");
	process.exit(1);
}
const leaks = [];
for (const src of js) {
	const code = readFileSync(join(dist, src.replace(/^\//, "")), "utf8");
	for (const lib of LAZY_ONLY)
		if (lib.markers.some((m) => code.includes(m)))
			leaks.push(`${lib.name} is in ${src}`);
}
// The extensions loader is fetched on every page of an installation with an extension: what it
// imports statically comes along, so the pieces of an extension's layout must be `import()`s of it.
const assetCode = (file) => readFileSync(join(dist, "assets", file), "utf8");
/** The chunks `file` imports statically (`import`/`export … from "./x.js"`, not `import()`), deep. */
function staticClosure(file) {
	const seen = new Set();
	const visit = (name) => {
		if (seen.has(name)) return;
		seen.add(name);
		let code;
		try {
			code = assetCode(name);
		} catch {
			return;
		}
		for (const m of code.matchAll(
			/\b(?:import|export)\b[^;"'`()]*?["'`]\.\/([^"'`]+\.js)["'`]/g,
		))
			visit(m[1]);
	};
	visit(file);
	return seen;
}
for (const file of readdirSync(join(dist, "assets"))) {
	if (!file.endsWith(".js") || !assetCode(file).includes(LOADER_MARKER))
		continue;
	for (const name of staticClosure(file)) {
		let code;
		try {
			code = assetCode(name);
		} catch {
			continue;
		}
		for (const lib of LAZY_ONLY)
			if (lib.notFromLoader && lib.markers.some((m) => code.includes(m)))
				leaks.push(
					`${lib.name} is imported statically by the extensions loader (/assets/${file}, through /assets/${name}): load it with import()`,
				);
	}
}

// Positive control: the markers must exist in some chunk of the build (the lazy one), or the leak
// check above could pass for ever after a library upgrade renames them.
const allChunks = readdirSync(join(dist, "assets")).filter((f) =>
	f.endsWith(".js"),
);
for (const lib of LAZY_ONLY) {
	const found = allChunks.some((f) => {
		const code = readFileSync(join(dist, "assets", f), "utf8");
		return lib.markers.some((m) => code.includes(m));
	});
	if (!found)
		leaks.push(
			`the markers of ${lib.name} are stale: no chunk of the build contains any of ${lib.markers.join(", ")}`,
		);
}
if (leaks.length > 0) {
	for (const leak of leaks) console.error(`check-bundle: ${leak}`);
	process.exit(1);
}
if (total > LIMIT) {
	console.error(
		`Initial JavaScript is over the budget by ${kb(total - LIMIT)}.`,
	);
	process.exit(1);
}
if (total > EXPECTED) {
	console.error(
		`Initial JavaScript grew past the plan-06 baseline (~172 KB) to ${kb(total)} (ceiling ${kb(EXPECTED)}): check \`sideEffects\` in packages/shared/package.json, or raise EXPECTED in scripts/check-bundle.mjs on purpose.`,
	);
	process.exit(1);
}
