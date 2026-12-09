import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	BackupError,
	createBackup,
	KEEP_FULL_BACKUPS,
	restoreBackup,
} from "./backup";
import { type CliConfig, ConfigError, loadCliConfig } from "./config";
import { stamp } from "./db";

/**
 * The `ocicat` command (`dist/cli.js`): `ocicat backup` and `ocicat restore`,
 * each with `--files-only`. Reads only `OCICAT_DATA_DIR`, `OCICAT_DATABASE_*`
 * and `OCICAT_S3_*`; never connects to nor migrates the database. With
 * PostgreSQL only `--files-only` runs: without it, both explain `pg_dump` /
 * `pg_restore` and exit 2.
 */

export type CliIo = {
	out(line: string): void;
	err(line: string): void;
	/** Clock (tests). */
	now?: () => number;
};

const USAGE = [
	"Usage: ocicat <command>",
	"",
	"  ocicat backup             Full backup in <OCICAT_DATA_DIR>/backups/<date>/: database,",
	"                           secret.key and files (attachments and logos; not with S3: copy the bucket yourself).",
	`                           It can run while Ocicat is running. The ${KEEP_FULL_BACKUPS} newest ones are kept.`,
	"                           With PostgreSQL it does not copy the database: it explains how to do it with pg_dump.",
	"  ocicat backup --files-only",
	"                           Only secret.key and the files, without the database (with PostgreSQL,",
	`                           the backup Ocicat makes). The ${KEEP_FULL_BACKUPS} newest ones are kept apart.`,
	"  ocicat restore <folder>   Restores a full backup. Ocicat must be stopped; what was there is moved",
	"                           to <OCICAT_DATA_DIR>/before-restore-<date>/. With PostgreSQL it explains pg_restore.",
	"  ocicat restore --files-only <folder>",
	"                           Restores only secret.key and the files of a backup made with --files-only;",
	"                           the database is not touched. Ocicat must be stopped.",
	"  ocicat help               This help.",
	"",
	"Variables: OCICAT_DATA_DIR (default ./data), OCICAT_DATABASE_URL if the database is PostgreSQL",
	"and OCICAT_S3_* if the files are in S3.",
	"",
	"With Docker:",
	"  docker compose exec ocicat ocicat backup",
	"  docker compose stop ocicat",
	"  docker compose run --rm --no-deps ocicat ocicat restore /data/backups/<date>",
	"  docker compose start ocicat",
];

const size = (bytes: number): string =>
	bytes < 1024 * 1024
		? `${Math.max(1, Math.round(bytes / 1024))} KB`
		: `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const plural = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

function bucketOf(s3: NonNullable<CliConfig["s3"]>): string {
	return s3.prefix
		? `the bucket “${s3.bucket}” (prefix “${s3.prefix}”)`
		: `the bucket “${s3.bucket}”`;
}

type PgDatabase = Extract<CliConfig["database"], { dialect: "postgres" }>;

/** A word as the shell reads it: as is when safe, else in single quotes. */
const shellWord = (s: string): string =>
	/^[A-Za-z0-9_.@%+=:,/-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * The connection options of `pg_dump` / `pg_restore` for a PostgreSQL URL
 * (`-h host [-p port] [-U user]`), its database name, the `PGSSLMODE=…`
 * prefix when the URL asks for TLS, and whether it is the `db` service of
 * `deploy/docker-compose.postgres.yml`. Never the password.
 */
function pgTarget(database: PgDatabase): {
	options: string;
	user: string;
	name: string;
	sslmode: string;
	inCompose: boolean;
} {
	const u = new URL(database.url);
	const decode = (s: string) => {
		try {
			return decodeURIComponent(s);
		} catch {
			return s;
		}
	};
	const user = decode(u.username);
	const name = decode(u.pathname.slice(1)) || user;
	const mode = u.searchParams.get("sslmode") ?? "";
	return {
		options: [
			`-h ${shellWord(u.hostname.replace(/^\[(.*)\]$/, "$1"))}`,
			...(u.port && u.port !== "5432" ? [`-p ${u.port}`] : []),
			...(user ? [`-U ${shellWord(user)}`] : []),
		].join(" "),
		user: user ? `-U ${shellWord(user)} ` : "",
		name: name ? shellWord(name) : "",
		sslmode: /^[a-z-]+$/.test(mode) ? `PGSSLMODE=${mode} ` : "",
		inCompose: u.hostname === "db",
	};
}

const IN_COMPOSE =
	"With deploy/docker-compose.postgres.yml, from the deploy/ folder (pg_dump is inside the PostgreSQL container):";

const PG_GUIDE = "Guide: docs/install/postgresql.md (Backups).";

/**
 * `pg_dump` with this installation's connection, writing `ocicat-<stamp>.dump`
 * readable only by its owner (umask 077), like the copies of `ocicat backup`:
 * it holds password hashes and encrypted secrets.
 */
function pgDumpCommand(database: PgDatabase, now: number): string {
	const t = pgTarget(database);
	return `(umask 077; ${t.sslmode}pg_dump -Fc ${t.options} -f ocicat-${stamp(new Date(now))}.dump${t.name ? ` ${t.name}` : ""})`;
}

/** Why `ocicat backup` does not copy a PostgreSQL database, and what does. */
function pgBackupAdvice(database: PgDatabase, now: number): string[] {
	const t = pgTarget(database);
	return [
		"With PostgreSQL, “ocicat backup” does not copy the database: copy it with pg_dump (from a machine that can reach the server) or with your provider's automatic backups. For example:",
		`  ${pgDumpCommand(database, now)}`,
		"pg_dump asks for the password (or reads it from ~/.pgpass): do not type it in the command.",
		...(t.inCompose
			? [
					IN_COMPOSE,
					`  (umask 077; docker compose exec -T db pg_dump -Fc ${t.user}${t.name} > ocicat-${stamp(new Date(now))}.dump)`,
				]
			: []),
		"secret.key and the files (attachments and logos) are copied separately, with Ocicat running: ocicat backup --files-only",
		PG_GUIDE,
	];
}

/** Why `ocicat restore` does not restore a PostgreSQL database, and what does. */
function pgRestoreAdvice(database: PgDatabase): string[] {
	const t = pgTarget(database);
	return [
		"With PostgreSQL, “ocicat restore” does not restore the database: use pg_restore or your provider's backups, with Ocicat stopped and into an empty database. For example:",
		`  ${t.sslmode}pg_restore --no-owner --exit-on-error ${t.options} -d ${t.name || "<database>"} ocicat-<date>.dump`,
		...(t.inCompose
			? [
					IN_COMPOSE,
					`  docker compose exec -T db pg_restore --no-owner --exit-on-error ${t.user}-d ${t.name || "<database>"} < ocicat-<date>.dump`,
				]
			: []),
		"secret.key and the files of a backup made with “ocicat backup --files-only” are restored with: ocicat restore --files-only <folder>",
		PG_GUIDE,
	];
}

async function backup(
	config: CliConfig,
	io: CliIo,
	now: number,
	filesOnly: boolean,
) {
	const r = await createBackup(config, { now, filesOnly });
	io.out(
		`${filesOnly ? "Files-only backup" : "Backup"} created in ${r.dir} (${size(r.bytes)}).`,
	);
	// Logos are files in the file store, like attachments: on disk they go with `files/`.
	const db = "the database (with the settings and the appearance)";
	const files = `${plural(r.files, "file", "files")} (attachments and logos)`;
	if (filesOnly) {
		const held = [
			...(r.secretKey ? ["secret.key"] : []),
			...(config.s3 ? [] : [files]),
		];
		if (held.length > 0) io.out(`Includes ${held.join(" and ")}.`);
	} else if (config.s3) {
		io.out(`Includes ${db}${r.secretKey ? " and secret.key" : ""}.`);
	} else {
		io.out(`Includes ${db}${r.secretKey ? ", secret.key" : ""} and ${files}.`);
	}
	if (config.s3)
		io.out(
			`Does NOT include the attachments or the logos: they are in S3, in ${bucketOf(config.s3)}. Copy that bucket separately with your provider's tool.`,
		);
	if (filesOnly)
		io.out(
			config.database.dialect === "postgres"
				? `Does NOT include the database (PostgreSQL): copy it with pg_dump or with your provider's backups, for example: ${pgDumpCommand(config.database, now)}`
				: "Does NOT include the database: for a full backup, use ocicat backup without --files-only.",
		);
	if (!r.secretKey)
		io.out(
			`Warning: the backup has no secret.key (there is none in ${config.dataDir}). After restoring it, Ocicat will create a new key and pause the agent webhooks until their secret is rotated.`,
		);
	for (const w of r.warnings) io.out(`Warning: ${w}.`);
	io.out(
		`The ${KEEP_FULL_BACKUPS} newest ${filesOnly ? "files-only" : "full"} backups are kept in ${join(config.dataDir, "backups")}.`,
	);
}

async function restore(
	config: CliConfig,
	io: CliIo,
	now: number,
	dir: string,
	filesOnly: boolean,
) {
	const { previous, manifest, warnings } = await restoreBackup(config, dir, {
		now,
		filesOnly,
	});
	io.out(
		filesOnly
			? `Files-only backup from ${manifest.createdAt} (Ocicat ${manifest.version}) restored in ${config.dataDir}: secret.key and the files. The database was not touched.`
			: `Backup from ${manifest.createdAt} (Ocicat ${manifest.version}) restored in ${config.dataDir}.`,
	);
	io.out(
		previous
			? `What was there is now in ${previous}; delete it once you have checked that everything is fine.`
			: "There was no previous data.",
	);
	if (!manifest.secretKey)
		io.out(
			"Warning: the backup has no secret.key: on start, Ocicat will create a new key and pause the agent webhooks; rotate the secret of each one.",
		);
	if (manifest.s3)
		io.out(
			`The backup has no attachments or logos (they were in S3): if needed, also recover ${config.s3 ? bucketOf(config.s3) : "the bucket"} with your provider's tool.`,
		);
	else if (config.s3)
		io.out(
			`Warning: the files of the backup are now in ${join(config.dataDir, "files")}, but this installation uses S3 (${bucketOf(config.s3)}): Ocicat will not see them until you upload them to the bucket or remove OCICAT_S3_*.`,
		);
	for (const w of warnings) io.out(`Warning: ${w}.`);
	io.out(
		"You can start Ocicat now (with Docker: docker compose start ocicat).",
	);
}

/**
 * Runs one command; resolves with the exit code (0 ok, 1 failed, 2 usage or
 * not something `ocicat` does: a PostgreSQL database without --files-only).
 */
export async function runCli(
	argv: string[],
	env: NodeJS.ProcessEnv,
	io: CliIo,
): Promise<number> {
	const [command, ...rest] = argv;
	if (command === "help" || command === "--help" || command === "-h") {
		for (const line of USAGE) io.out(line);
		return 0;
	}
	const usage = (problem?: string) => {
		if (problem) io.err(problem);
		for (const line of USAGE) io.err(line);
		return 2;
	};
	if (command === undefined) return usage();
	if (command !== "backup" && command !== "restore")
		return usage(`Unknown command: “${command}”.`);
	const filesOnly = rest.includes("--files-only");
	const args = rest.filter((a) => a !== "--files-only");
	const option = args.find((a) => a.startsWith("-"));
	if (option !== undefined) return usage(`Unknown option: “${option}”.`);
	if (command === "backup" && args.length > 0)
		return usage("ocicat backup only accepts --files-only.");
	if (command === "restore" && args.length !== 1)
		return usage(
			"Give the folder of the backup: ocicat restore [--files-only] <folder> (for example /data/backups/20261115-100000).",
		);
	try {
		const config = loadCliConfig(env);
		const now = io.now?.() ?? Date.now();
		if (config.database.dialect === "postgres" && !filesOnly) {
			const advice =
				command === "backup"
					? pgBackupAdvice(config.database, now)
					: pgRestoreAdvice(config.database);
			for (const line of advice) io.err(line);
			return 2;
		}
		if (command === "backup") await backup(config, io, now, filesOnly);
		else await restore(config, io, now, args[0] as string, filesOnly);
		return 0;
	} catch (err) {
		if (err instanceof BackupError || err instanceof ConfigError) {
			io.err(err.message);
			return 1;
		}
		io.err(
			`Unexpected error: ${err instanceof Error ? err.message : String(err)}`,
		);
		return 1;
	}
}

/** True when this module is the program being run (also through a symlink such as /usr/local/bin/ocicat). */
function isEntry(): boolean {
	const entry = process.argv[1];
	if (!entry) return false;
	try {
		return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
}

if (isEntry()) {
	runCli(process.argv.slice(2), process.env, {
		out: (line) => console.log(line),
		err: (line) => console.error(line),
	}).then((code) => {
		process.exitCode = code;
	});
}
