// deploy/docker-compose.postgres.yml: Ocicat + PostgreSQL 16 (+ Caddy), checked with
// `docker compose config` (it only reads files: no image is pulled, nothing runs).
// Without Docker the compose checks are skipped with a message.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const deployDir = fileURLToPath(new URL("../deploy/", import.meta.url));
const composeFile = join(deployDir, "docker-compose.postgres.yml");

const hasCompose =
	spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status ===
	0;
const skip = hasCompose ? false : "docker compose is not available";

/**
 * `docker compose config` of the PostgreSQL compose, as a user runs it: the
 * compose file and the Caddyfile copied into a folder with this `.env`, which
 * picks the file with COMPOSE_FILE (no -f), as postgresql.md says.
 */
function config(env) {
	const dir = mkdtempSync(join(tmpdir(), "ocicat-compose-pg-"));
	try {
		for (const f of ["docker-compose.postgres.yml", "Caddyfile"])
			copyFileSync(join(deployDir, f), join(dir, f));
		writeFileSync(
			join(dir, ".env"),
			Object.entries({ COMPOSE_FILE: "docker-compose.postgres.yml", ...env })
				.map(([k, v]) => `${k}=${v}`)
				.join("\n"),
		);
		const r = spawnSync(
			"docker",
			[
				"compose",
				"--project-name",
				"ocicat-compose-pg-test",
				"config",
				"--format",
				"json",
			],
			{
				encoding: "utf8",
				// Only what the test says: a POSTGRES_* in the caller's shell must not leak in.
				env: { PATH: process.env.PATH, HOME: process.env.HOME },
				cwd: dir,
			},
		);
		return {
			status: r.status,
			err: r.stderr,
			json: r.status === 0 ? JSON.parse(r.stdout) : null,
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const BASE = {
	OCICAT_DOMAIN: "board.mycompany.com",
	POSTGRES_PASSWORD: "a1b2c3d4e5f6",
};

test("the PostgreSQL compose runs Ocicat against PostgreSQL 16 with a volume and a healthcheck", {
	skip,
}, () => {
	const r = config(BASE);
	assert.equal(r.status, 0, r.err);
	const { ocicat, db, caddy } = r.json.services;
	assert.ok(caddy, "Caddy is in front, as in docker-compose.yml");
	assert.match(db.image, /^postgres:16@sha256:[0-9a-f]{64}$/);
	assert.equal(db.restart, "unless-stopped");
	assert.deepEqual(
		db.volumes.map((v) => [v.type, v.target]),
		[["volume", "/var/lib/postgresql/data"]],
	);
	assert.match(db.healthcheck.test.join(" "), /pg_isready/);
	assert.equal(db.environment.POSTGRES_USER, "ocicat");
	assert.equal(db.environment.POSTGRES_DB, "ocicat");
	assert.equal(db.environment.POSTGRES_PASSWORD, BASE.POSTGRES_PASSWORD);
	assert.equal(db.ports, undefined, "PostgreSQL publishes no port");
	// Ocicat: the URL comes from the POSTGRES_* variables; /data still holds secret.key and files/.
	assert.equal(
		ocicat.environment.OCICAT_DATABASE_URL,
		`postgres://ocicat:${BASE.POSTGRES_PASSWORD}@db:5432/ocicat`,
	);
	assert.deepEqual(
		ocicat.volumes.map((v) => v.target),
		["/data"],
	);
	assert.equal(ocicat.depends_on.db.condition, "service_healthy");
	assert.equal(ocicat.ports, undefined, "Ocicat publishes no port");
	assert.ok(r.json.volumes["ocicat-pg"], "a named volume for PostgreSQL");
});

test("the user and the database name can be changed; the URL follows", {
	skip,
}, () => {
	const r = config({ ...BASE, POSTGRES_USER: "board", POSTGRES_DB: "records" });
	assert.equal(r.status, 0, r.err);
	const { ocicat, db } = r.json.services;
	assert.equal(db.environment.POSTGRES_USER, "board");
	assert.equal(db.environment.POSTGRES_DB, "records");
	assert.equal(
		ocicat.environment.OCICAT_DATABASE_URL,
		`postgres://board:${BASE.POSTGRES_PASSWORD}@db:5432/records`,
	);
});

test("without POSTGRES_PASSWORD the compose refuses to start and says which variable", {
	skip,
}, () => {
	const r = config({ OCICAT_DOMAIN: BASE.OCICAT_DOMAIN });
	assert.notEqual(r.status, 0);
	assert.match(r.err, /POSTGRES_PASSWORD/);
});

test("the compose file invents no OCICAT_* name and uses the official Debian image", () => {
	const text = readFileSync(composeFile, "utf8");
	const names = new Set(text.match(/OCICAT_[A-Z0-9_]*[A-Z0-9]/g) ?? []);
	for (const name of names)
		assert.ok(
			[
				"OCICAT_IMAGE",
				"OCICAT_DOMAIN",
				"OCICAT_PUBLIC_URL",
				"OCICAT_TRUST_PROXY",
				"OCICAT_DATABASE_URL",
			].includes(name),
			`docker-compose.postgres.yml names ${name}`,
		);
	// Debian, not alpine: its collation and pg_dump are the ones the tests use.
	assert.match(text, /image: postgres:16@sha256:[0-9a-f]{64}\s*$/m);
});
