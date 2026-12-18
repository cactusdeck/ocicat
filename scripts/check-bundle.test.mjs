import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-bundle.mjs", import.meta.url));

/** A dist folder whose index.html loads `entry` and preloads the other initial chunks. */
function makeDist(
	chunks,
	{
		board = 'const x = "DndLiveRegion"; const y = "ocicat-command-palette"; const z = "ocicat-inbox-page"; const e = "ocicat-theme-engine"; const l = "ocicat-extensions-loader"; const p = "ocicat-license-page"; const c = "ocicat-calendar-page"; const b = "ocicat-public-board"; const d = "ocicat-description-editor";',
		views = 'const v = "ocicat-extension-views"; const f = "ocicat-filter-bar"; const k = "ocicat-task-peek";',
	} = {},
) {
	const dir = mkdtempSync(join(tmpdir(), "ocicat-bundle-"));
	mkdirSync(join(dir, "assets"));
	const [entry, ...preloaded] = Object.keys(chunks);
	for (const [name, code] of Object.entries(chunks))
		writeFileSync(join(dir, "assets", name), code);
	writeFileSync(
		join(dir, "index.html"),
		`<!doctype html><script type="module" src="/assets/${entry}"></script>${preloaded
			.map((n) => `<link rel="modulepreload" href="/assets/${n}">`)
			.join("")}`,
	);
	// A lazy chunk that index.html does not mention.
	writeFileSync(join(dir, "assets", "BoardPage.js"), board);
	// Another one: what an extension's project view brings (frame, filter bar, task panel).
	writeFileSync(join(dir, "assets", "hostViews.js"), views);
	return dir;
}

const run = (dir) => spawnSync("node", [script, dir], { encoding: "utf8" });

test("passes when the initial chunks are small and free of the lazy-only libraries", () => {
	const dir = makeDist({ "index.js": "console.log(1)", "ui.js": "export {}" });
	try {
		const r = run(dir);
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /total/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails and names the chunk when drag and drop is in the entry chunk", () => {
	const dir = makeDist({ "index.js": 'const a = "DndDescribedBy-";' });
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /@dnd-kit/);
		assert.match(r.stderr, /\/assets\/index\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when a preloaded chunk carries it, even without the live-region marker", () => {
	const dir = makeDist({
		"index.js": "console.log(1)",
		"vendor.js": 'import "@dnd-kit/core";',
	});
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /\/assets\/vendor\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when no chunk of the build carries the markers any more (they went stale)", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{ board: "const x = 1;" },
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /@dnd-kit/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails and names the palette when its chunk leaked into the entry chunk", () => {
	const dir = makeDist({ "index.js": 'const a = "ocicat-command-palette";' });
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /palette/i);
		assert.match(r.stderr, /\/assets\/index\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when the palette marker went stale in every chunk", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{ board: 'const x = "DndLiveRegion"; const p = "ocicat-license-page";' },
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /palette/i);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("flags the editor in an initial chunk", () => {
	for (const marker of ["ocicat-description-editor", "ProseMirror"]) {
		const dir = makeDist({
			"index.js": "console.log(1)",
			"vendor.js": `const editor = "${marker}";`,
		});
		try {
			const r = run(dir);
			assert.equal(r.status, 1);
			assert.match(r.stderr, /description editor/);
			assert.match(r.stderr, /\/assets\/vendor\.js/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

test("fails when the description editor's markers went stale in every chunk", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{
			board:
				'const x = "DndLiveRegion"; const y = "ocicat-command-palette"; const z = "ocicat-inbox-page"; const e = "ocicat-theme-engine"; const l = "ocicat-extensions-loader"; const p = "ocicat-license-page"; const c = "ocicat-calendar-page"; const b = "ocicat-public-board";',
		},
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /description editor/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails and names the inbox when its page leaked into the entry chunk", () => {
	const dir = makeDist({ "index.js": 'const a = "ocicat-inbox-page";' });
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /inbox/i);
		assert.match(r.stderr, /\/assets\/index\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when the inbox marker went stale in every chunk", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{
			board:
				'const x = "DndLiveRegion"; const y = "ocicat-command-palette"; const p = "ocicat-license-page";',
		},
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /inbox/i);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails and names the theme engine when it leaked into the entry chunk", () => {
	const dir = makeDist({
		"index.js": 'throw new Error("ocicat-theme-engine: invalid color");',
	});
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /theme engine/i);
		assert.match(r.stderr, /\/assets\/index\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when the theme engine marker went stale in every chunk", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{
			board:
				'const x = "DndLiveRegion"; const y = "ocicat-command-palette"; const z = "ocicat-inbox-page"; const p = "ocicat-license-page";',
		},
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /theme engine/i);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("accepts a lazy chunk that carries the theme engine", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{
			board:
				'const x = "DndLiveRegion"; const y = "ocicat-command-palette"; const z = "ocicat-inbox-page"; const e = "ocicat-theme-engine"; const l = "ocicat-extensions-loader"; const p = "ocicat-license-page"; const c = "ocicat-calendar-page"; const b = "ocicat-public-board"; const d = "ocicat-description-editor";',
		},
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 0, r.stderr);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails and names the extensions loader when it leaked into the entry chunk", () => {
	const dir = makeDist({
		"index.js": 'console.warn("ocicat-extensions-loader: left out");',
	});
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /extensions loader/i);
		assert.match(r.stderr, /\/assets\/index\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when the extensions loader marker went stale in every chunk", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{
			board:
				'const x = "DndLiveRegion"; const y = "ocicat-command-palette"; const z = "ocicat-inbox-page"; const e = "ocicat-theme-engine"; const p = "ocicat-license-page";',
		},
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /extensions loader/i);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails and names the license page when it leaked into the entry chunk", () => {
	const dir = makeDist({ "index.js": 'const a = "ocicat-license-page";' });
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /license page/i);
		assert.match(r.stderr, /\/assets\/index\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when the license page marker went stale in every chunk", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{
			board:
				'const x = "DndLiveRegion"; const y = "ocicat-command-palette"; const z = "ocicat-inbox-page"; const e = "ocicat-theme-engine"; const l = "ocicat-extensions-loader";',
		},
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /license page/i);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails and names the calendar page when it leaked into the entry chunk", () => {
	const dir = makeDist({ "index.js": 'const a = "ocicat-calendar-page";' });
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /calendar page/i);
		assert.match(r.stderr, /\/assets\/index\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when the calendar page marker went stale in every chunk", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{
			board:
				'const x = "DndLiveRegion"; const y = "ocicat-command-palette"; const z = "ocicat-inbox-page"; const e = "ocicat-theme-engine"; const l = "ocicat-extensions-loader"; const p = "ocicat-license-page";',
		},
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /calendar page/i);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails and names the public board page when it leaked into the entry chunk", () => {
	const dir = makeDist({ "index.js": 'const a = "ocicat-public-board";' });
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /public board/i);
		assert.match(r.stderr, /\/assets\/index\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when the public board page marker went stale in every chunk", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{
			board:
				'const x = "DndLiveRegion"; const y = "ocicat-command-palette"; const z = "ocicat-inbox-page"; const e = "ocicat-theme-engine"; const l = "ocicat-extensions-loader"; const p = "ocicat-license-page"; const c = "ocicat-calendar-page";',
		},
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /public board/i);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("ignores stylesheets the server serves (like /theme.css) instead of the build", () => {
	const dir = makeDist({ "index.js": "console.log(1)" });
	try {
		writeFileSync(
			join(dir, "index.html"),
			'<!doctype html><link rel="stylesheet" href="/theme.css"><script type="module" src="/assets/index.js"></script>',
		);
		const r = run(dir);
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /Initial CSS/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

/** Code whose gzip size is about `kb` KB: base64 of random bytes gzips back to about those bytes. */
const incompressible = (kb) =>
	`const blob = "${randomBytes(kb * 1000).toString("base64")}";`;

test("fails past the plan-06 baseline, well under the budget, and names the sideEffects setting", () => {
	const dir = makeDist({ "index.js": incompressible(200) });
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /baseline/);
		assert.match(r.stderr, /sideEffects/);
		assert.match(r.stderr, /packages\/shared\/package\.json/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("passes just under the baseline", () => {
	const dir = makeDist({ "index.js": incompressible(180) });
	try {
		const r = run(dir);
		assert.equal(r.status, 0, r.stderr);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails and names the extension's view frame, the filter bar or the task panel in the initial chunks", () => {
	for (const [marker, name] of [
		["ocicat-extension-views", /extension's project views/i],
		["ocicat-filter-bar", /filter bar/i],
		["ocicat-task-peek", /task panel/i],
	]) {
		const dir = makeDist({
			"index.js": "console.log(1)",
			"vendor.js": `const a = "${marker}";`,
		});
		try {
			const r = run(dir);
			assert.equal(r.status, 1);
			assert.match(r.stderr, name);
			assert.match(r.stderr, /\/assets\/vendor\.js/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

test("fails when the view frame's marker went stale in every chunk", () => {
	const dir = makeDist(
		{ "index.js": "console.log(1)" },
		{ views: 'const f = "ocicat-filter-bar"; const k = "ocicat-task-peek";' },
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /stale/);
		assert.match(r.stderr, /extension's project views/i);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

/** A dist whose lazy loader chunk (`loader.js`) has `loader` as its code, next to `chunks`. */
function distWithLoader(loader, chunks = {}) {
	const dir = makeDist({ "index.js": "console.log(1)" });
	writeFileSync(
		join(dir, "assets", "loader.js"),
		`const m = "ocicat-extensions-loader";${loader}`,
	);
	for (const [name, code] of Object.entries(chunks))
		writeFileSync(join(dir, "assets", name), code);
	return dir;
}

test("passes when the extensions loader asks for the view frame only with import()", () => {
	const dir = distWithLoader(
		'import{a as b}from"./ui.js";const F=()=>import("./hostViews.js");',
		{ "ui.js": "export const a = 1;" },
	);
	try {
		const r = run(dir);
		assert.equal(r.status, 0, r.stderr);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fails when the extensions loader imports the frame, the bar or the panel statically, even through another chunk", () => {
	for (const [loader, chunks, name] of [
		['import{v}from"./hostViews.js";', {}, /extension's project views/i],
		[
			'import"./shared.js";',
			{
				"shared.js": 'export*from"./bar.js";',
				"bar.js": 'const f = "ocicat-filter-bar";',
			},
			/filter bar/i,
		],
		[
			'import{p as q}from"./peek.js";',
			{ "peek.js": 'export const p = "ocicat-task-peek";' },
			/task panel/i,
		],
	]) {
		const dir = distWithLoader(loader, chunks);
		try {
			const r = run(dir);
			assert.equal(r.status, 1, r.stdout);
			assert.match(r.stderr, /extensions loader/i);
			assert.match(r.stderr, name);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});
