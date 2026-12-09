// The guides and deploy/ may only name OCICAT_* variables that exist, and the
// configuration guide must name every variable the server reads.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(root, rel), "utf8");

/** `OCICAT_FOO` names; a trailing underscore (`OCICAT_S3_*`) is a prefix, not a name. */
const names = (text) =>
	new Set((text.match(/OCICAT_[A-Z0-9_]*[A-Z0-9]/g) ?? []).filter(Boolean));

const configNames = names(read("apps/server/src/config.ts"));
// config.ts builds these two from a template: OCICAT_${prefix}_CLIENT_ID
for (const p of ["GOOGLE", "GITHUB"])
	for (const k of ["CLIENT_ID", "CLIENT_SECRET"])
		configNames.add(`OCICAT_${p}_${k}`);

const deployFiles = readdirSync(join(root, "deploy")).filter(
	(f) => !f.startsWith(".env.bak"),
);
const composeNames = new Set();
for (const f of deployFiles.filter((f) => /^docker-compose.*\.yml$/.test(f)))
	for (const n of names(read(`deploy/${f}`))) composeNames.add(n);

// The only names deploy/ may add to config.ts: Caddy's site address, the image to run and the
// build argument a local build of that image needs.
const deployOnly = new Set(["OCICAT_DOMAIN", "OCICAT_IMAGE", "OCICAT_VERSION"]);
const deployKnown = new Set([...configNames, ...deployOnly]);
const known = new Set([...configNames, ...composeNames, "OCICAT_VERSION"]);
/** The install guides: English, and their Spanish pairs. */
const INSTALL = ["docs/install", "docs/es/install"];
const guidesOf = (dir) =>
	readdirSync(join(root, dir)).filter((f) => f.endsWith(".md"));
const guidePaths = INSTALL.flatMap((dir) =>
	guidesOf(dir).map((f) => `${dir}/${f}`),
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

test("OCICAT_VERSION is the Dockerfile's build argument", () => {
	assert.match(read("Dockerfile"), /\nARG OCICAT_VERSION\n/);
});

test("every OCICAT_* named in deploy/ exists in config.ts (or is one of deploy's own)", () => {
	let seen = 0;
	for (const [file, text] of texts(deployFiles.map((f) => `deploy/${f}`)))
		for (const name of names(text)) {
			seen++;
			assert.ok(
				deployKnown.has(name),
				`${file} names ${name}, which config.ts does not read`,
			);
		}
	assert.ok(composeNames.size > 0, "no OCICAT_* found in the compose files");
	assert.ok(seen > 0, "no OCICAT_* found in deploy/");
});

test("every OCICAT_* named in docs/install exists in config.ts or the compose files", () => {
	for (const [file, text] of texts(guidePaths))
		for (const name of names(text))
			assert.ok(
				known.has(name),
				`${file} names ${name}, which nothing defines`,
			);
});

test("configuration.md names every variable of config.ts", () => {
	for (const dir of INSTALL) {
		const text = read(`${dir}/configuration.md`);
		const doc = names(text);
		for (const name of configNames)
			assert.ok(
				doc.has(name),
				`${dir}/configuration.md does not mention ${name}`,
			);
		assert.ok(doc.has("PORT") || /\bPORT\b/.test(text), dir);
	}
});

test("configuration.md explains mail from the admin screen and that the environment wins", () => {
	for (const [dir, heading, screen, testMail, env] of [
		[
			"docs/install",
			"## Mail",
			/Administration → Email/,
			/Send test email/,
			/Set by the environment/,
		],
		[
			"docs/es/install",
			"## Correo",
			/Administración → Correo/,
			/Enviar correo de prueba/,
			/Configurado por el entorno/,
		],
	]) {
		const doc = read(`${dir}/configuration.md`);
		const from = doc.indexOf(`\n${heading}\n`);
		assert.ok(from > 0, `${dir}/configuration.md has no ${heading} section`);
		const mail = doc.slice(from, doc.indexOf("\n## ", from + 1));
		assert.match(mail, screen, `${dir}: it does not point to the admin screen`);
		assert.match(mail, testMail, `${dir}: it does not mention the test mail`);
		assert.match(mail, env, `${dir}: it does not say the environment wins`);
	}
});

test("every pg_dump in the guides and deploy/ writes its dump with umask 077 (0600, like ocicat backup)", () => {
	const files = [...guidePaths, ...deployFiles.map((f) => `deploy/${f}`)];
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
	for (const dir of INSTALL) {
		const guides = guidesOf(dir);
		for (const f of [
			"README.md",
			"platforms.md",
			"backups-and-upgrades.md",
			"configuration.md",
			"troubleshooting.md",
			"postgresql.md",
		])
			assert.ok(guides.includes(f), `${dir}/${f} is missing`);
	}
});

test("postgresql.md covers creating the database, the URL, TLS, the pool, backups and one process per database", () => {
	for (const [dir, noCopy] of [
		["docs/install", /copy beforehand/],
		["docs/es/install", /copia previa/],
	]) {
		const doc = read(`${dir}/postgresql.md`);
		for (const [what, pattern] of [
			["creating the database", /CREATE DATABASE/],
			["a role that owns the database (PG 15+)", /OWNER/],
			["the public schema", /`public`/],
			["the URL", /OCICAT_DATABASE_URL=postgres:\/\//],
			["TLS", /sslmode=verify-full/],
			["the pool", /OCICAT_DATABASE_POOL/],
			["pg_dump", /pg_dump -Fc/],
			["pg_restore", /pg_restore/],
			["files-only backups", /ocicat backup --files-only/],
			["files-only restore", /ocicat restore --files-only/],
			["the compose file", /docker-compose\.postgres\.yml/],
			// The server's own console line, in English in both languages.
			["one process per database", /Another Ocicat is already using this/],
			["no pre-migration copy", noCopy],
		])
			assert.match(
				doc,
				pattern,
				`${dir}/postgresql.md does not explain ${what}`,
			);
		for (const guide of ["configuration.md", "backups-and-upgrades.md"])
			assert.match(
				read(`${dir}/${guide}`),
				/\(postgresql\.md(#[^)]*)?\)/,
				`${dir}/${guide} does not link to postgresql.md`,
			);
	}
});

/** Every `docs/….md` that a text of the server, deploy/ or the sample module names, with who names it. */
function namedGuides() {
	const found = new Map();
	for (const dir of ["apps/server/src", "deploy", "e2e/fixtures"])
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

test("every guide a text names exists", () => {
	const guides = namedGuides();
	assert.ok(guides.size > 0, "no guide named in the server or deploy/");
	for (const [guide, file] of guides)
		assert.ok(
			existsSync(join(root, guide)),
			`${file} names ${guide}, which does not exist`,
		);
});

test("the configuration guide a text names exists", () => {
	assert.ok(namedGuides().has("docs/install/configuration.md"));
	assert.ok(existsSync(join(root, "docs/install/configuration.md")));
});
