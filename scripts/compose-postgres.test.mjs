// deploy/docker-compose.postgres.yml: Pulso + PostgreSQL 16 (+ Caddy), checked with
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
	const dir = mkdtempSync(join(tmpdir(), "pulso-compose-pg-"));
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
				"pulso-compose-pg-test",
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
	PULSO_DOMAIN: "board.mycompany.com",
	POSTGRES_PASSWORD: "a1b2c3d4e5f6",
};

test("the PostgreSQL compose runs Pulso against PostgreSQL 16 with a volume and a healthcheck", {
	skip,
}, () => {
	const r = config(BASE);
	assert.equal(r.status, 0, r.err);
	const { pulso, db, caddy } = r.json.services;
	assert.ok(caddy, "Caddy is in front, as in docker-compose.yml");
	assert.match(db.image, /^postgres:16@sha256:[0-9a-f]{64}$/);
	assert.equal(db.restart, "unless-stopped");
	assert.deepEqual(
		db.volumes.map((v) => [v.type, v.target]),
		[["volume", "/var/lib/postgresql/data"]],
	);
	assert.match(db.healthcheck.test.join(" "), /pg_isready/);
	assert.equal(db.environment.POSTGRES_USER, "pulso");
	assert.equal(db.environment.POSTGRES_DB, "pulso");
	assert.equal(db.environment.POSTGRES_PASSWORD, BASE.POSTGRES_PASSWORD);
	assert.equal(db.ports, undefined, "PostgreSQL publishes no port");
	// Pulso: the URL comes from the POSTGRES_* variables; /data still holds secret.key and files/.
	assert.equal(
		pulso.environment.PULSO_DATABASE_URL,
		`postgres://pulso:${BASE.POSTGRES_PASSWORD}@db:5432/pulso`,
	);
	assert.deepEqual(
		pulso.volumes.map((v) => v.target),
		["/data"],
	);
	assert.equal(pulso.depends_on.db.condition, "service_healthy");
	assert.equal(pulso.ports, undefined, "Pulso publishes no port");
	assert.ok(r.json.volumes["pulso-pg"], "a named volume for PostgreSQL");
});

test("the user and the database name can be changed; the URL follows", {
	skip,
}, () => {
	const r = config({ ...BASE, POSTGRES_USER: "board", POSTGRES_DB: "records" });
	assert.equal(r.status, 0, r.err);
	const { pulso, db } = r.json.services;
	assert.equal(db.environment.POSTGRES_USER, "board");
	assert.equal(db.environment.POSTGRES_DB, "records");
	assert.equal(
		pulso.environment.PULSO_DATABASE_URL,
		`postgres://board:${BASE.POSTGRES_PASSWORD}@db:5432/records`,
	);
});

test("without POSTGRES_PASSWORD the compose refuses to start and says which variable", {
	skip,
}, () => {
	const r = config({ PULSO_DOMAIN: BASE.PULSO_DOMAIN });
	assert.notEqual(r.status, 0);
	assert.match(r.err, /POSTGRES_PASSWORD/);
});

test("the compose file invents no PULSO_* name and uses the official Debian image", () => {
	const text = readFileSync(composeFile, "utf8");
	const names = new Set(text.match(/PULSO_[A-Z0-9_]*[A-Z0-9]/g) ?? []);
	for (const name of names)
		assert.ok(
			[
				"PULSO_IMAGE",
				"PULSO_DOMAIN",
				"PULSO_PUBLIC_URL",
				"PULSO_TRUST_PROXY",
				"PULSO_DATABASE_URL",
			].includes(name),
			`docker-compose.postgres.yml names ${name}`,
		);
	// Debian, not alpine: its collation and pg_dump are the ones the tests use.
	assert.match(text, /image: postgres:16@sha256:[0-9a-f]{64}\s*$/m);
});
