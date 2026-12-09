// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the strings are source code under test.
// The Spanish here is the input of the check under test.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isSpanish, lex, scan } from "./check-spanish.mjs";

const script = fileURLToPath(new URL("./check-spanish.mjs", import.meta.url));

function put(dir, files) {
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), content);
	}
}

function makeRepo(t, files) {
	const dir = mkdtempSync(join(tmpdir(), "ocicat-spanish-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q"], { cwd: dir });
	put(dir, files);
	return dir;
}

const kinds = (t, files, options) =>
	scan(makeRepo(t, files), options).map((h) => h.kind);

const run = (dir, ...args) =>
	spawnSync("node", [script, ...args], { cwd: dir, encoding: "utf8" });

const catalogue = {
	"web/i18n/es.ts":
		'export default { "a": "Hecho", "b": "Hola, {name}", "c": "{n} de {m}", "d": "Demasiados intentos. Espera." };\n',
};

const cases = [
	[
		"a Spanish error message",
		"src/a.ts",
		'throw new OcicatError("x", "Ese estado no existe");',
		["string"],
	],
	[
		"a bilingual text",
		"src/a.ts",
		'const a = { es: "Ese estado no existe", en: "That status does not exist" };',
		[],
	],
	[
		"a nested Spanish side, with a function",
		"src/a.ts",
		'const a = { es: { days: ["lunes"], of: (n) => (n === 1 ? "1 tarea" : `$' +
			'{n} tareas`) }, en: { days: ["Monday"] } };',
		[],
	],
	[
		"Spanish in the English side",
		"src/a.ts",
		'const a = { es: "Ese estado", en: "Ese estado" };',
		["en-text"],
	],
	["pick", "src/a.ts", 'pick(locale, "Hecho", "Done");', []],
	[
		"Spanish as the English argument of pick",
		"src/a.ts",
		'pick(locale, "Hecho", "Hecho");',
		["en-text"],
	],
	[
		"zod's pick is not ours",
		"src/a.ts",
		'schema.pick({ a: true }, "Ese estado no existe");',
		["string"],
	],
	["a Spanish comment", "src/a.ts", "// Busca la tarea", ["comment"]],
	[
		"a quoted label in a comment",
		"src/a.ts",
		"// Shows «Sin asignar» on the card",
		[],
	],
	[
		"quoted accented labels in a comment",
		"src/a.ts",
		'// Says «Sesión», “Épica” or "Título" there',
		[],
	],
	[
		"a quotation that wraps over two comment lines",
		"src/a.ts",
		"// The card says «Sin\n// sesión» when nobody has it.",
		[],
	],
	["a Spanish identifier", "src/a.ts", "const claves = [];", ["identifier"]],
	[
		"a Spanish part of a camelCase name",
		"src/a.ts",
		"const userClaves = [];",
		["identifier"],
	],
	[
		"a name that only contains Spanish letters",
		"src/a.tsx",
		"export const a = <Textarea getOwnPropertyDescriptor />;",
		[],
	],
	["a Spanish template", "src/a.ts", "const s = `Hola ${name}`;", ["string"]],
	[
		"a string inside a template expression",
		"src/a.ts",
		'const s = `State: ${done ? "Hecho" : "open"}`;',
		["string"],
	],
	["a regex", "src/a.ts", "const r = s.split(/[áé]/);", []],
	[
		"a quote inside a regex",
		"src/a.ts",
		'const r = s.replace(/"/g, ""); // fine',
		[],
	],
	["an escaped accent", "src/a.ts", 'const s = "sesi\\u00f3n";', ["string"]],
	[
		"JSX text and attributes",
		"src/a.tsx",
		'export const A = () => <p title="Sin fecha">Guardar cambios</p>;',
		["string", "string"],
	],
	[
		"an apostrophe in JSX text",
		"src/a.tsx",
		"export const A = () => <p>Don't {count} worry</p>; // ok",
		[],
	],
	[
		"a generic arrow in a .tsx file",
		"src/a.tsx",
		"const id = <T,>(x: T) => x; const a = n < max && n > 0;",
		[],
	],
	[
		"a message compared with a constant",
		"src/a.ts",
		"if (e.message === JIRA_TEXT) retry();",
		["message-compare"],
	],
	[
		"a message compared with a literal, on the right",
		"src/a.ts",
		'if ("gone" !== err?.message) retry();',
		["message-compare"],
	],
	[
		"typeof a message",
		"src/a.ts",
		'if (typeof e.message === "string") retry(e.message === other.message);',
		[],
	],
	[
		"typeof the message of a cast",
		"src/a.ts",
		'if (typeof (e as Failure)?.message === "string") retry();',
		[],
	],
	[
		"a message of a cast compared with a literal",
		"src/a.ts",
		'if ((e as Failure)?.message === "gone") retry();',
		["message-compare"],
	],
	[
		"a Spanish test name",
		"a.test.ts",
		'test("crea una tarea", () => {});',
		["test-name"],
	],
	[
		"a Spanish name after each",
		"a.test.ts",
		'it.each([[1, 2]])("crea %s tareas", () => {});',
		["test-name"],
	],
	[
		"a Spanish describe",
		"a.test.ts",
		'test.describe.only("el tablero de tareas", () => {});',
		["test-name"],
	],
	[
		"a test name that quotes a label",
		"a.test.ts",
		'it("shows «Sin asignar» on the card", () => {});',
		[],
	],
	[
		"Spanish test data",
		"a.test.ts",
		'const t = { title: "Diseñar el logo" };',
		["test-data"],
	],
	[
		"test data in a testing folder",
		"src/testing/kit.ts",
		'export const title = "Tarea suelta";',
		["test-data"],
	],
	[
		"a data file of a test",
		"src/fixtures/a.json",
		'{\n"title": "Tarea"\n}',
		["test-data"],
	],
	[
		"a CSV fixture",
		"e2e/fixtures/a.csv",
		"Title,Status\nLogo,Hecho",
		["test-data"],
	],
	[
		"JSON that is no test data",
		"data/a.json",
		'{ "title": "Tarea" }',
		["prose"],
	],
	["a Spanish file name", "src/importaciones/x.ts", "export {};", ["filename"]],
	[
		"a comment in a deploy file",
		"deploy/.env.example",
		"# Copia este archivo",
		["prose"],
	],
	["a Dockerfile", "Dockerfile", "# Copia los archivos", ["prose"]],
	["a CSS comment", "a.css", "a {\n/* El borde de la tarjeta */\n}", ["prose"]],
	[
		"a SQL comment",
		"a.sql",
		"-- Borra las tareas antiguas\nSELECT 1;",
		["prose"],
	],
	["Spanish HTML", "a.html", "<p>Recupera tu licencia</p>", ["markup"]],
	[
		"an HTML attribute",
		"a.html",
		'<input placeholder="Tu correo" data-x="Tu correo">',
		["markup"],
	],
	["Spanish prose", "docs/a.md", "Copia este archivo.", ["prose"]],
	[
		"a quoted label and file name in prose",
		"docs/a.md",
		'The button «Guardar cambios» writes `copias-y-actualizaciones.md`,\n“Sin sesión” and "Épica".',
		[],
	],
	[
		"a comment in a fenced block",
		"docs/a.md",
		"Run this:\n\n```js\n// guarda los ids en tu base de datos\n```\n",
		["prose"],
	],
	[
		"a string in a fenced block is not a quotation",
		"docs/a.md",
		'```json\n{ "status": "En curso" }\n```\n',
		["prose"],
	],
	[
		"a label in «» in a fenced block",
		"docs/a.md",
		"```\npress «Guardar sesión»\n```\n",
		[],
	],
	// I3: what `${…}` holds is read.
	[
		"a compose message inside ${…}",
		"deploy/compose.yml",
		"PASSWORD: ${PASSWORD:?pon la clave en tu archivo}",
		["prose"],
	],
	[
		"a bare shell variable",
		"deploy/a.sh",
		'echo "${tarea} ${OCICAT.clave}"',
		[],
	],
	// I4: no file type goes unread.
	[
		"a workflow",
		".github/workflows/a.yml",
		'name: "Copia las tareas"',
		["prose"],
	],
	[
		"a package description",
		"package.json",
		'{ "description": "Tablero de tareas" }',
		["prose"],
	],
	["an ignore file", ".gitignore", "# Copias de la base de datos", ["prose"]],
	["a file without extension", "NOTICE", "Copia este archivo", ["prose"]],
	[
		"an SVG title",
		"a.svg",
		"<svg><title>Tablero de tareas</title></svg>",
		["markup"],
	],
	[
		"a CSS content string",
		"a.css",
		'a::after { content: "Sin fecha"; }',
		["prose"],
	],
	[
		"a SQL string",
		"a.sql",
		"INSERT INTO s (name) VALUES ('En curso');",
		["prose"],
	],
	["a binary file", "a.png", "\0Sin fecha", []],
	// Regular expressions outside tests.
	[
		"a Spanish regex in a script",
		"scripts/a.mjs",
		"const r = /Copia creada en (\\S+)/;",
		["string"],
	],
	[
		"an alternation with a Spanish word",
		"src/a.ts",
		"const r = /^(?:ciclo|cycle)\\s*(\\d+)$/i;",
		["string"],
	],
	[
		"accented classes and ranges",
		"src/a.ts",
		"const r = [/[áàä]/g, /[^a-záéíóúñ\\p{L}]+/u, /(?<name>\\b\\w+)/, /[¿¡]/];",
		[],
	],
	[
		"a Spanish regex in a test",
		"a.test.ts",
		"expect(x).toMatch(/Sin fecha/);",
		[],
	],
	// A label in single quotes inside a test name.
	[
		"a test name with a label in single quotes",
		"a.test.ts",
		"it(\"offers only the epics, and 'Sin épica'\", () => {});",
		[],
	],
	[
		"apostrophes are no quotation",
		"a.test.ts",
		"it(\"the epic's título stays in the project's list\", () => {});",
		["test-name"],
	],
];

for (const [name, path, source, expected] of cases)
	test(`${name}: ${expected.join(", ") || "nothing"}`, (t) => {
		assert.deepEqual(kinds(t, { [path]: `${source}\n` }), expected);
	});

test("a hit names its file, line and text", (t) => {
	const dir = makeRepo(t, {
		"src/a.ts": 'const a = 1;\n/*\n * Busca la tarea\n */\nlog("Sin fecha");\n',
	});
	assert.deepEqual(scan(dir), [
		{ path: "src/a.ts", line: 5, kind: "string", text: "Sin fecha" },
		{ path: "src/a.ts", line: 3, kind: "comment", text: "Busca la tarea" },
	]);
});

test("a test may repeat the Spanish the product says", (t) => {
	const dir = makeRepo(t, {
		...catalogue,
		"server/a.ts":
			'export const t = { es: "Ese " + "estado no existe", en: "No" };\n',
		"a.test.ts": [
			'expect(x).toBe("Hecho");',
			'expect(x).toBe("Hola, Ana");',
			'expect(x).toBe("Demasiados intentos");',
			'expect(x).toBe("Ese estado no existe");',
			'expect(x).toBe("Diseñar el logo de la web");',
		].join("\n"),
	});
	const found = scan(dir, {
		allow: { paths: [{ glob: "web/i18n/es.ts", why: "catalogue" }] },
	});
	// «{n} de {m}» in the catalogue does not excuse a sentence that has « de ».
	assert.deepEqual(
		found.map((h) => h.text),
		["Diseñar el logo de la web"],
	);
});

test("--corpus-root adds another repository's Spanish, and --corpus picks the files", (t) => {
	const other = makeRepo(t, catalogue);
	const own = makeRepo(t, { "a.test.ts": 'expect(x).toBe("Hecho");\n' });
	assert.equal(run(own).status, 1);
	assert.equal(run(own, "--corpus-root", other).status, 0);
	assert.equal(
		run(own, "--corpus-root", other, "--corpus", "none/**").status,
		1,
	);
});

test("reads nothing outside --root and --corpus-root", (t) => {
	const outside = makeRepo(t, {
		"secret.ts": 'log("Sin fecha");\n',
		...catalogue,
	});
	const repo = makeRepo(t, {
		"sibling.ts": 'log("Sin fecha");\n',
		"inner/a.test.ts": 'expect(x).toBe("Hecho");\n',
	});
	symlinkSync(join(outside, "secret.ts"), join(repo, "inner/linked.ts"));
	mkdirSync(join(repo, "inner/i18n"));
	symlinkSync(join(outside, "web/i18n/es.ts"), join(repo, "inner/i18n/es.ts"));
	assert.deepEqual(
		scan(join(repo, "inner")).map((h) => `${h.path} ${h.kind}`),
		["a.test.ts test-data"],
	);
});

test("an allowed path or exact text is no hit, and every entry needs a reason", (t) => {
	const dir = makeRepo(t, {
		"docs/es/a.md": "Copia este archivo.\n",
		"src/a.ts": 'const a = ["hecho", "Sin fecha"];\n',
		"allow.json": JSON.stringify({
			paths: [{ glob: "docs/es/**", why: "Spanish docs" }],
			texts: [{ path: "src/a.ts", text: "hecho", why: "recognised input" }],
		}),
		"bad.json": JSON.stringify({ paths: [{ glob: "src/**" }] }),
	});
	const r = run(dir, "--allow", "allow.json");
	assert.equal(r.status, 1);
	assert.match(r.stderr, /src\/a\.ts:1 string: Sin fecha\n/);
	assert.doesNotMatch(r.stderr, /hecho|docs\/es/);
	const bad = run(dir, "--allow", "bad.json");
	assert.equal(bad.status, 2);
	assert.match(bad.stderr, /without a reason/);
});

test("an allow entry that excuses nothing fails", (t) => {
	const dir = makeRepo(t, {
		"src/a.ts": 'log("hecho");\n',
		"allow.json": JSON.stringify({
			texts: [
				{ path: "src/a.ts", text: "hecho", why: "recognised input" },
				{ path: "src/a.ts", text: "listo", why: "recognised input" },
			],
		}),
		"scripts/.keep": "",
	});
	const allow = ["--allow", "allow.json"];
	const r = run(dir, ...allow);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /src\/a\.ts: listo .*remove it from the allow list/);
	assert.doesNotMatch(r.stderr, /hecho/);
	// Neither a baseline nor pruning hides it.
	assert.equal(run(dir, ...allow, "--write-baseline").status, 1);
	const baseline = ["--baseline", "scripts/spanish-baseline.json"];
	assert.equal(run(dir, ...allow, ...baseline, "--prune-baseline").status, 1);
});

test("an allowed text is not allowed as the English side", (t) => {
	const dir = makeRepo(t, {
		"src/a.ts": 'const a = { en: "Hola" };\nlog("Hola");\n',
	});
	const found = scan(dir, {
		allow: { texts: [{ path: "src/a.ts", text: "Hola", why: "greeting" }] },
	});
	assert.deepEqual(
		found.map((h) => h.kind),
		["en-text"],
	);
});

test("a syntax error in an inline script names the file", (t) => {
	const dir = makeRepo(t, {
		"a.html": '<script>const a = "open;\n</script>\n',
	});
	const r = run(dir);
	assert.equal(r.status, 2);
	assert.match(r.stderr, /a\.html: .*line/);
});

test("a long text is cut to 80 characters in the report", (t) => {
	const dir = makeRepo(t, { "a.md": `Sin ${"fecha ".repeat(40)}\n` });
	const line = run(dir).stderr.split("\n")[0];
	assert.equal(line.replace("a.md:1 prose: ", "").length, 80);
});

test("the baseline: written once, then only new Spanish fails", (t) => {
	const dir = makeRepo(t, {
		"src/a.ts": 'const a = ["Sin fecha", "Sin fecha"];\nlog("Hecho");\n',
		"scripts/.keep": "",
	});
	assert.equal(run(dir, "--write-baseline").status, 0);
	const file = join(dir, "scripts/spanish-baseline.json");
	assert.equal(
		readFileSync(file, "utf8"),
		[
			"[",
			'{"path":"src/a.ts","kind":"string","text":"Hecho"},',
			'{"path":"src/a.ts","kind":"string","text":"Sin fecha"},',
			'{"path":"src/a.ts","kind":"string","text":"Sin fecha"}',
			"]",
			"",
		].join("\n"),
	);
	const check = () => run(dir, "--baseline", "scripts/spanish-baseline.json");
	assert.equal(check().status, 0);

	// Writing again would accept whatever is new.
	const again = run(dir, "--write-baseline");
	assert.equal(again.status, 2);
	assert.match(again.stderr, /only shrinks/);

	// One more occurrence of a text already there is new.
	put(dir, {
		"src/a.ts":
			'const a = ["Sin fecha", "Sin fecha", "Sin fecha"];\nlog("Hecho");\n',
	});
	const added = check();
	assert.equal(added.status, 1);
	assert.match(added.stderr, /src\/a\.ts:1 string: Sin fecha/);
});

test("an entry that no longer appears fails until it is pruned, and pruning never adds", (t) => {
	const dir = makeRepo(t, {
		"a.ts": 'log("Sin fecha");\nlog("Hecho");\n',
		"scripts/.keep": "",
	});
	const file = "scripts/spanish-baseline.json";
	assert.equal(run(dir, "--write-baseline").status, 0);
	put(dir, { "a.ts": 'log("Sin fecha");\nlog("Tarea nueva");\n' });

	const stale = run(dir, "--baseline", file);
	assert.equal(stale.status, 1);
	assert.match(stale.stderr, /Hecho .*remove it from the baseline/);
	assert.match(stale.stderr, /a\.ts:2 string: Tarea nueva/);

	const pruned = run(dir, "--baseline", file, "--prune-baseline");
	assert.equal(pruned.status, 1, "the new text still fails");
	assert.match(pruned.stdout, /1 removed, 1 left/);
	assert.deepEqual(JSON.parse(readFileSync(join(dir, file), "utf8")), [
		{ path: "a.ts", kind: "string", text: "Sin fecha" },
	]);

	put(dir, { "a.ts": "export {};\n" });
	assert.equal(run(dir, "--baseline", file, "--prune-baseline").status, 0);
	assert.equal(readFileSync(join(dir, file), "utf8"), "[]\n");
	assert.equal(run(dir, "--baseline", file).status, 0);
});

test("a wrong argument is refused", (t) => {
	const dir = makeRepo(t, {});
	for (const args of [["--fix"], ["--root"], ["--prune-baseline"]])
		assert.equal(run(dir, ...args).status, 2, args.join(" "));
});

test("a file the lexer cannot read fails loudly", (t) => {
	const dir = makeRepo(t, { "a.ts": 'const a = "open;\n' });
	const r = run(dir);
	assert.equal(r.status, 2);
	assert.match(r.stderr, /a\.ts: .*line 1/);
});

test("lex: templates and elements are one token each, with their code inside", () => {
	const tokens = lex(
		'f(`a ${b("c")} d`, /x\\/y/g, 4 / 2, <p id="i">t {u}</p>); // v',
		{ jsx: true },
	);
	assert.deepEqual(
		tokens.map((t) => t.type),
		[
			"ident",
			"punct",
			"template",
			"punct",
			"regex",
			"punct",
			"number",
			"punct",
			"number",
			"punct",
			"jsx",
			"punct",
			"punct",
			"comment",
		],
	);
	assert.equal(tokens[2].value, "a ${} d");
	assert.deepEqual(
		tokens[2].expressions[0].map((t) => t.value),
		["b", "(", "c", ")"],
	);
	assert.deepEqual(
		tokens[10].tokens.map((t) => `${t.type}:${t.value}`),
		[
			"ident:p",
			"ident:id",
			"string:i",
			"jsxtext:t",
			"punct:{",
			"ident:u",
			"punct:}",
		],
	);
});

test("detection: accents, marks and the word list; English that quotes one word passes", () => {
	for (const text of [
		"¿Seguro?",
		"Sesión",
		"Crear proyecto",
		"Hecho",
		"Elige una opción",
		"base de datos",
		"No encontramos esa",
		"no es un objeto",
		"Crear token",
		"Exportar CSV",
		"Cliente desconocido",
		"Error inesperado",
		"SIGTERM recibido",
		"Instalar Ocicat",
	])
		assert.equal(isSpanish(text), true, text);
	for (const text of [
		"Done",
		"The tarea column is renamed to task",
		"Open https://example.com/tarea/proyecto",
		"Run `ocicat copia` and {fecha}",
		"No error",
		"A total of 3 items in the general panel",
		"es",
		"en-US, es, de",
		"no token",
		"Filter by tarea",
		"The proyecto field is gone",
	])
		assert.equal(isSpanish(text), false, text);
});
