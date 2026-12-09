// The public guides come in two languages: docs/<path>.md in English and
// docs/es/<path>.md in Spanish. A pair keeps the same shape and the same commands,
// every relative link (and its #anchor) leads somewhere, and no page sends its
// reader to the other language except through the pair link at its top.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const docs = join(root, "docs");
const spanish = join(docs, "es");

/** The guides under `dir`, as paths relative to it. */
const guidesIn = (dir) =>
	readdirSync(dir, { recursive: true })
		.map(String)
		.filter((f) => f.endsWith(".md"))
		.sort();

const english = guidesIn(docs).filter((f) => !f.startsWith("es/"));
const read = (file) => readFileSync(file, "utf8");

/** Every page of both languages, with its pair. */
const pages = english.flatMap((name) => [
	{ file: join(docs, name), pair: join(spanish, name), label: "Español" },
	{ file: join(spanish, name), pair: join(docs, name), label: "English" },
]);

const FENCE = /^[ \t]*```(\w*)[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm;
const prose = (text) => text.replace(FENCE, "");
const blocks = (text) =>
	[...text.matchAll(FENCE)].map((m) => ({ lang: m[1], body: m[2] }));

/** The anchor GitHub gives each heading. */
function anchors(text) {
	const seen = new Map();
	const out = new Set();
	for (const m of prose(text).matchAll(/^#{1,6} +(.+?) *$/gm)) {
		const slug = m[1]
			.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
			.toLowerCase()
			.replace(/[^\p{L}\p{N}\p{M} _-]/gu, "")
			.replaceAll(" ", "-");
		const n = seen.get(slug) ?? 0;
		seen.set(slug, n + 1);
		out.add(n === 0 ? slug : `${slug}-${n}`);
	}
	return out;
}

/** The relative links of a page, outside its code blocks and code spans. */
const links = (text) =>
	[
		...prose(text)
			.replace(/`[^`\n]*`/g, "``")
			.matchAll(/\[([^\]]*)\]\(([^)\s]+)\)/g),
	]
		.map((m) => ({ label: m[1], href: m[2] }))
		.filter((l) => !/^[a-z][a-z0-9+.-]*:/i.test(l.href));

/** The sample values each language writes in its own words inside commands. */
const PLACEHOLDERS = [
	["tablero.miempresa.com", "board.example.com"],
	["Tablero.MiEmpresa.com", "Board.Example.com"],
	["db.miempresa.com", "db.example.com"],
	["smtp.miempresa.com", "smtp.example.com"],
	["miempresa.com", "example.com"],
	["yo@", "me@"],
	["pega-aquí-la-clave", "paste-the-password-here"],
	["una-clave-larga", "a-long-password"],
	["/ruta/a/ocicat/deploy", "/path/to/ocicat/deploy"],
	["<carpeta del volumen>", "<volume folder>"],
	["./copias/", "./copies/"],
	["/backups/vuelta", "/backups/restored"],
	["<tu dominio>", "<your domain>"],
	["{tu-dominio}", "{your-domain}"],
	["<TU_TOKEN>", "<YOUR_TOKEN>"],
];
const inEnglish = (text) =>
	PLACEHOLDERS.reduce((t, [es, en]) => t.replaceAll(es, en), text);

/** Commands, settings and console output: what a reader copies. */
const copied = (text) =>
	blocks(text)
		.filter((b) => ["", "sh", "bash", "sql"].includes(b.lang))
		.map((b) => inEnglish(b.body).trim());

test("every guide has its pair in the other language", () => {
	assert.ok(english.length >= 12, `only ${english.length} English guides`);
	assert.deepEqual(guidesIn(spanish), english);
});

test("a pair has the same sections and the same commands", () => {
	let commands = 0;
	for (const name of english) {
		const en = read(join(docs, name));
		const es = read(join(spanish, name));
		for (const level of ["##", "###", "####"]) {
			const count = (t) =>
				prose(t).match(new RegExp(`^${level} `, "gm"))?.length ?? 0;
			assert.equal(count(en), count(es), `${name}: ${level} headings`);
		}
		assert.deepEqual(
			blocks(en).map((b) => b.lang),
			blocks(es).map((b) => b.lang),
			`${name}: code blocks`,
		);
		assert.deepEqual(copied(en), copied(es), `${name}: commands`);
		commands += copied(en).length;
	}
	assert.ok(commands > 0, "no command block was compared");
});

test("every page opens with the link to its pair", () => {
	for (const { file, pair, label } of pages) {
		const first = read(file).split("\n")[0];
		const href = relative(dirname(file), pair);
		assert.equal(first, `[${label}](${href})`, relative(root, file));
	}
});

test("every relative link and anchor leads somewhere", () => {
	let followed = 0;
	let anchored = 0;
	for (const { file } of pages) {
		for (const { href } of links(read(file))) {
			const [path, anchor] = href.split("#");
			const target = path ? resolve(dirname(file), path) : file;
			const where = `${relative(root, file)} links ${href}`;
			assert.ok(existsSync(target), `${where}: no such file`);
			followed += 1;
			if (anchor === undefined) continue;
			assert.ok(statSync(target).isFile(), `${where}: not a page`);
			assert.ok(
				anchors(read(target)).has(decodeURIComponent(anchor)),
				`${where}: no such heading`,
			);
			anchored += 1;
		}
	}
	assert.ok(followed > 0, "no relative link was checked");
	assert.ok(anchored > 0, "no anchor was checked");
});

test("an anchor to a heading that does not exist is caught", () => {
	const found = anchors("# One\n\n## `OCICAT_X`: two, three\n\n## One\n");
	assert.deepEqual([...found], ["one", "ocicat_x-two-three", "one-1"]);
	assert.ok(!found.has("four"));
});

test("a page links to the other language only through its pair link", () => {
	let checked = 0;
	for (const { file, pair } of pages) {
		const mine = file.startsWith(`${spanish}/`);
		const text = read(file).split("\n").slice(1).join("\n");
		for (const { href } of links(text)) {
			const path = href.split("#")[0];
			if (!path) continue;
			const target = resolve(dirname(file), path);
			if (!target.endsWith(".md") || !target.startsWith(`${docs}/`)) continue;
			assert.equal(
				target.startsWith(`${spanish}/`),
				mine,
				`${relative(root, file)} links ${href} (pair: ${relative(root, pair)})`,
			);
			checked += 1;
		}
	}
	assert.ok(checked > 0, "no link between guides was checked");
});

test("the guides name no other product", () => {
	for (const { file } of pages)
		assert.doesNotMatch(
			read(file),
			/\bPro\b|[Mm]obile app|app móvil|Cactus Grid/,
			relative(root, file),
		);
});

test("the root pages link only to files that exist, and the READMEs pair up", () => {
	const roots = [
		"README.md",
		"README.es.md",
		"CONTRIBUTING.md",
		"CLA.md",
		"CLA.es.md",
	];
	let followed = 0;
	for (const name of roots) {
		const file = join(root, name);
		for (const { href } of links(read(file))) {
			const path = href.split("#")[0];
			if (!path) continue;
			assert.ok(existsSync(resolve(root, path)), `${name} links ${href}`);
			followed += 1;
		}
	}
	assert.ok(followed > 20, `only ${followed} links were followed`);
	assert.match(read(join(root, "README.md")), /\]\(README\.es\.md\)/);
	assert.match(read(join(root, "README.es.md")), /\]\(README\.md\)/);
	assert.match(read(join(root, "CLA.md")), /^\[Español\]\(CLA\.es\.md\)/);
	assert.match(read(join(root, "CLA.es.md")), /^\[English\]\(CLA\.md\)/);
});
