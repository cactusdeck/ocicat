// The guides and deploy/ may only name PULSO_* variables that exist, and the
// configuration guide must name every variable the server reads.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(root, rel), "utf8");

/** `PULSO_FOO` names; a trailing underscore (`PULSO_S3_*`) is a prefix, not a name. */
const names = (text) =>
	new Set((text.match(/PULSO_[A-Z0-9_]*[A-Z0-9]/g) ?? []).filter(Boolean));

const configNames = names(read("apps/server/src/config.ts"));
// config.ts builds these two from a template: PULSO_${prefix}_CLIENT_ID
for (const p of ["GOOGLE", "GITHUB"])
	for (const k of ["CLIENT_ID", "CLIENT_SECRET"])
		configNames.add(`PULSO_${p}_${k}`);

const deployFiles = readdirSync(join(root, "deploy")).filter(
	(f) => !f.startsWith(".env.bak"),
);
const composeNames = new Set();
for (const f of deployFiles.filter((f) => /^docker-compose.*\.yml$/.test(f)))
	for (const n of names(read(`deploy/${f}`))) composeNames.add(n);

// The only names deploy/ may add to config.ts: Caddy's site address and the image to run.
const deployOnly = new Set(["PULSO_DOMAIN", "PULSO_IMAGE"]);
const deployKnown = new Set([...configNames, ...deployOnly]);
const known = new Set([...configNames, ...composeNames]);
const guides = readdirSync(join(root, "docs/install")).filter((f) =>
	f.endsWith(".md"),
);

/** Text of each file in `files`, skipping folders (deploy/test). */
function* texts(files) {
	for (const file of files) {
		let text;
		try {
			text = read(file);
		} catch {
			continue;
		}
		yield [file, text];
	}
}

test("every PULSO_* named in deploy/ exists in config.ts (or is PULSO_DOMAIN / PULSO_IMAGE)", () => {
	let seen = 0;
	for (const [file, text] of texts(deployFiles.map((f) => `deploy/${f}`)))
		for (const name of names(text)) {
			seen++;
			assert.ok(
				deployKnown.has(name),
				`${file} names ${name}, which config.ts does not read`,
			);
		}
	assert.ok(composeNames.size > 0, "no PULSO_* found in the compose files");
	assert.ok(seen > 0, "no PULSO_* found in deploy/");
});

test("every PULSO_* named in docs/install exists in config.ts or the compose files", () => {
	for (const [file, text] of texts(guides.map((f) => `docs/install/${f}`)))
		for (const name of names(text))
			assert.ok(
				known.has(name),
				`${file} names ${name}, which nothing defines`,
			);
});

test("configuracion.md names every variable of config.ts", () => {
	const doc = names(read("docs/install/configuracion.md"));
	for (const name of configNames)
		assert.ok(doc.has(name), `configuracion.md does not mention ${name}`);
	assert.ok(
		doc.has("PORT") || /\bPORT\b/.test(read("docs/install/configuracion.md")),
	);
});

test("configuracion.md explains mail from the admin screen and that the environment wins", () => {
	const doc = read("docs/install/configuracion.md");
	const mail = doc.slice(
		doc.indexOf("## Correo"),
		doc.indexOf("\n## ", doc.indexOf("## Correo") + 1),
	);
	assert.ok(mail.length > 0, "configuracion.md has no ## Correo section");
	assert.match(mail, /Administración/, "it does not point to the admin screen");
	assert.match(
		mail,
		/Correo de prueba|correo de prueba/,
		"it does not mention the test mail",
	);
	assert.match(
		mail,
		/Configurado por el entorno/,
		"it does not say the environment wins",
	);
});

test("every pg_dump in the guides and deploy/ writes its dump with umask 077 (0600, like pulso backup)", () => {
	const files = [
		...guides.map((g) => `docs/install/${g}`),
		...deployFiles.map((f) => `deploy/${f}`),
	];
	for (const [guide, text] of texts(files)) {
		for (const line of text.split("\n")) {
			// Command lines only (in code blocks, comments or a cron entry), not prose.
			if (!/^[#\s]*(\(|\d|\*|docker|pg_dump|PGSSLMODE)/.test(line)) continue;
			if (!/pg_dump -Fc/.test(line)) continue;
			assert.match(
				line,
				/umask 077/,
				`${guide}: pg_dump without umask 077: ${line.trim()}`,
			);
		}
	}
});

test("the guides exist and the five of the brief are all there", () => {
	for (const f of [
		"README.md",
		"plataformas.md",
		"copias-y-actualizaciones.md",
		"configuracion.md",
		"problemas.md",
		"postgresql.md",
	])
		assert.ok(guides.includes(f), `falta docs/install/${f}`);
});

test("postgresql.md covers creating the database, the URL, TLS, the pool, backups and one process per database", () => {
	const doc = read("docs/install/postgresql.md");
	for (const [what, pattern] of [
		["creating the database", /CREATE DATABASE/],
		["a role that owns the database (PG 15+)", /OWNER/],
		["the public schema", /`public`/],
		["the URL", /PULSO_DATABASE_URL=postgres:\/\//],
		["TLS", /sslmode=verify-full/],
		["the pool", /PULSO_DATABASE_POOL/],
		["pg_dump", /pg_dump -Fc/],
		["pg_restore", /pg_restore/],
		["files-only backups", /pulso backup --files-only/],
		["files-only restore", /pulso restore --files-only/],
		["the compose file", /docker-compose\.postgres\.yml/],
		["one process per database", /Otro Pulso ya usa esta base de datos/],
		["no pre-migration copy", /copia previa/],
	])
		assert.match(doc, pattern, `postgresql.md does not explain ${what}`);
	for (const guide of ["configuracion.md", "copias-y-actualizaciones.md"])
		assert.match(
			read(`docs/install/${guide}`),
			/\(postgresql\.md(#[^)]*)?\)/,
			`${guide} does not link to postgresql.md`,
		);
});

/** Every `docs/….md` that a text of the server or of deploy/ names, with who names it. */
function namedGuides() {
	const found = new Map();
	for (const dir of ["apps/server/src", "deploy"])
		for (const entry of readdirSync(join(root, dir), {
			recursive: true,
			withFileTypes: true,
		})) {
			if (!entry.isFile() || /\.test\.ts$/.test(entry.name)) continue;
			const file = join(entry.parentPath, entry.name);
			for (const guide of readFileSync(file, "utf8").match(
				/docs\/[a-z/-]+\.md/g,
			) ?? [])
				found.set(guide, file.slice(root.length));
		}
	return found;
}

// Written by the task that translates the guides; until then its link has no file.
const NOT_WRITTEN_YET = "docs/install/configuration.md";

test("every guide a text names exists", () => {
	const guides = namedGuides();
	assert.ok(guides.size > 0, "no guide named in the server or deploy/");
	for (const [guide, file] of guides)
		if (guide !== NOT_WRITTEN_YET)
			assert.ok(
				existsSync(join(root, guide)),
				`${file} names ${guide}, which does not exist`,
			);
});

test("the configuration guide a text names exists", {
	todo: "docs/install/configuration.md is written with the English guides",
}, () => {
	assert.ok(existsSync(join(root, NOT_WRITTEN_YET)));
});
