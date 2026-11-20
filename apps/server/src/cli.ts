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
 * The `pulso` command (`dist/cli.js`): `pulso backup` and `pulso restore`,
 * each with `--files-only`. Reads only `PULSO_DATA_DIR`, `PULSO_DATABASE_*`
 * and `PULSO_S3_*`; never connects to nor migrates the database. With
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
	"Uso: pulso <orden>",
	"",
	"  pulso backup             Copia completa en <PULSO_DATA_DIR>/backups/<fecha>/: base de datos,",
	"                           secret.key y archivos (adjuntos y logos; con S3 no van: copia el bucket aparte).",
	`                           Se puede hacer con Pulso en marcha. Se guardan las ${KEEP_FULL_BACKUPS} más recientes.`,
	"                           Con PostgreSQL no copia la base: explica cómo hacerlo con pg_dump.",
	"  pulso backup --files-only",
	"                           Solo secret.key y los archivos, sin la base de datos (con PostgreSQL,",
	`                           la copia que hace Pulso). Se guardan aparte las ${KEEP_FULL_BACKUPS} más recientes.`,
	"  pulso restore <carpeta>  Restaura una copia completa. Pulso tiene que estar parado; lo que había queda",
	"                           en <PULSO_DATA_DIR>/before-restore-<fecha>/. Con PostgreSQL explica pg_restore.",
	"  pulso restore --files-only <carpeta>",
	"                           Restaura solo secret.key y los archivos de una copia hecha con --files-only;",
	"                           la base de datos no se toca. Pulso tiene que estar parado.",
	"  pulso help               Esta ayuda.",
	"",
	"Variables: PULSO_DATA_DIR (por defecto ./data), PULSO_DATABASE_URL si la base es PostgreSQL",
	"y PULSO_S3_* si los archivos están en S3.",
	"",
	"Con Docker:",
	"  docker compose exec pulso pulso backup",
	"  docker compose stop pulso",
	"  docker compose run --rm --no-deps pulso pulso restore /data/backups/<fecha>",
	"  docker compose start pulso",
];

const size = (bytes: number): string =>
	bytes < 1024 * 1024
		? `${Math.max(1, Math.round(bytes / 1024))} KB`
		: `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const plural = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

function bucketOf(s3: NonNullable<CliConfig["s3"]>): string {
	return s3.prefix
		? `el bucket «${s3.bucket}» (prefijo «${s3.prefix}»)`
		: `el bucket «${s3.bucket}»`;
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
	"Con deploy/docker-compose.postgres.yml, desde la carpeta deploy/ (pg_dump va en el contenedor de PostgreSQL):";

const PG_GUIDE = "Guía: docs/install/postgresql.md (Copias de seguridad).";

/**
 * `pg_dump` with this installation's connection, writing `pulso-<stamp>.dump`
 * readable only by its owner (umask 077), like the copies of `pulso backup`:
 * it holds password hashes and encrypted secrets.
 */
function pgDumpCommand(database: PgDatabase, now: number): string {
	const t = pgTarget(database);
	return `(umask 077; ${t.sslmode}pg_dump -Fc ${t.options} -f pulso-${stamp(new Date(now))}.dump${t.name ? ` ${t.name}` : ""})`;
}

/** Why `pulso backup` does not copy a PostgreSQL database, and what does. */
function pgBackupAdvice(database: PgDatabase, now: number): string[] {
	const t = pgTarget(database);
	return [
		"Con PostgreSQL, «pulso backup» no copia la base de datos: cópiala con pg_dump (desde una máquina que llegue al servidor) o con las copias automáticas de tu proveedor. Por ejemplo:",
		`  ${pgDumpCommand(database, now)}`,
		"pg_dump te pide la contraseña (o la lee de ~/.pgpass): no la escribas en la orden.",
		...(t.inCompose
			? [
					IN_COMPOSE,
					`  (umask 077; docker compose exec -T db pg_dump -Fc ${t.user}${t.name} > pulso-${stamp(new Date(now))}.dump)`,
				]
			: []),
		"secret.key y los archivos (adjuntos y logos) se copian aparte, con Pulso en marcha: pulso backup --files-only",
		PG_GUIDE,
	];
}

/** Why `pulso restore` does not restore a PostgreSQL database, and what does. */
function pgRestoreAdvice(database: PgDatabase): string[] {
	const t = pgTarget(database);
	return [
		"Con PostgreSQL, «pulso restore» no restaura la base de datos: usa pg_restore o las copias de tu proveedor, con Pulso parado y sobre una base vacía. Por ejemplo:",
		`  ${t.sslmode}pg_restore --no-owner --exit-on-error ${t.options} -d ${t.name || "<base>"} pulso-<fecha>.dump`,
		...(t.inCompose
			? [
					IN_COMPOSE,
					`  docker compose exec -T db pg_restore --no-owner --exit-on-error ${t.user}-d ${t.name || "<base>"} < pulso-<fecha>.dump`,
				]
			: []),
		"secret.key y los archivos de una copia hecha con «pulso backup --files-only» se restauran con: pulso restore --files-only <carpeta>",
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
		`${filesOnly ? "Copia de solo archivos" : "Copia"} creada en ${r.dir} (${size(r.bytes)}).`,
	);
	// Logos are files in the file store, like attachments: on disk they go with `files/`.
	const db = "la base de datos (con los ajustes y la apariencia)";
	const files = `${plural(r.files, "archivo", "archivos")} (adjuntos y logos)`;
	if (filesOnly) {
		const held = [
			...(r.secretKey ? ["secret.key"] : []),
			...(config.s3 ? [] : [files]),
		];
		if (held.length > 0) io.out(`Incluye ${held.join(" y ")}.`);
	} else if (config.s3) {
		io.out(`Incluye ${db}${r.secretKey ? " y secret.key" : ""}.`);
	} else {
		io.out(`Incluye ${db}${r.secretKey ? ", secret.key" : ""} y ${files}.`);
	}
	if (config.s3)
		io.out(
			`NO incluye los archivos adjuntos ni los logos: están en S3, en ${bucketOf(config.s3)}. Copia ese bucket aparte con la herramienta de tu proveedor.`,
		);
	if (filesOnly)
		io.out(
			config.database.dialect === "postgres"
				? `NO incluye la base de datos (PostgreSQL): cópiala con pg_dump o con las copias de tu proveedor, por ejemplo: ${pgDumpCommand(config.database, now)}`
				: "NO incluye la base de datos: para una copia completa, usa pulso backup sin --files-only.",
		);
	if (!r.secretKey)
		io.out(
			`Aviso: la copia va sin secret.key (no existe en ${config.dataDir}). Tras restaurarla, Pulso creará una clave nueva y pausará los webhooks de agentes hasta que se rote su secreto.`,
		);
	for (const w of r.warnings) io.out(`Aviso: ${w}.`);
	io.out(
		`Se guardan las ${KEEP_FULL_BACKUPS} copias ${filesOnly ? "de solo archivos" : "completas"} más recientes en ${join(config.dataDir, "backups")}.`,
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
			? `Copia de solo archivos del ${manifest.createdAt} (Pulso ${manifest.version}) restaurada en ${config.dataDir}: secret.key y los archivos. La base de datos no se tocó.`
			: `Copia del ${manifest.createdAt} (Pulso ${manifest.version}) restaurada en ${config.dataDir}.`,
	);
	io.out(
		previous
			? `Lo que había quedó en ${previous}; bórralo cuando compruebes que todo está bien.`
			: "No había datos anteriores.",
	);
	if (!manifest.secretKey)
		io.out(
			"Aviso: la copia no trae secret.key: al arrancar, Pulso creará una clave nueva y pausará los webhooks de agentes; rota el secreto de cada uno.",
		);
	if (manifest.s3)
		io.out(
			`La copia no trae archivos adjuntos ni logos (estaban en S3): si hace falta, recupera también ${config.s3 ? bucketOf(config.s3) : "el bucket"} con la herramienta de tu proveedor.`,
		);
	else if (config.s3)
		io.out(
			`Aviso: los archivos de la copia quedaron en ${join(config.dataDir, "files")}, pero esta instalación usa S3 (${bucketOf(config.s3)}): Pulso no los verá hasta subirlos al bucket o quitar PULSO_S3_*.`,
		);
	for (const w of warnings) io.out(`Aviso: ${w}.`);
	io.out("Ya puedes arrancar Pulso (con Docker: docker compose start pulso).");
}

/**
 * Runs one command; resolves with the exit code (0 ok, 1 failed, 2 usage or
 * not something `pulso` does: a PostgreSQL database without --files-only).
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
		return usage(`Orden desconocida: «${command}».`);
	const filesOnly = rest.includes("--files-only");
	const args = rest.filter((a) => a !== "--files-only");
	const option = args.find((a) => a.startsWith("-"));
	if (option !== undefined) return usage(`Opción desconocida: «${option}».`);
	if (command === "backup" && args.length > 0)
		return usage("pulso backup solo admite --files-only.");
	if (command === "restore" && args.length !== 1)
		return usage(
			"Indica la carpeta de la copia: pulso restore [--files-only] <carpeta> (por ejemplo /data/backups/20261115-100000).",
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
			`Error inesperado: ${err instanceof Error ? err.message : String(err)}`,
		);
		return 1;
	}
}

/** True when this module is the program being run (also through a symlink such as /usr/local/bin/pulso). */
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
