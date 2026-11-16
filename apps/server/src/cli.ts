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

/**
 * The `pulso` command (`dist/cli.js`): `pulso backup` and `pulso restore`.
 * Reads only `PULSO_DATA_DIR` and `PULSO_S3_*`; never migrates the database.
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
	"  pulso restore <carpeta>  Restaura una copia. Pulso tiene que estar parado; lo que había queda",
	"                           en <PULSO_DATA_DIR>/before-restore-<fecha>/.",
	"  pulso help               Esta ayuda.",
	"",
	"Variables: PULSO_DATA_DIR (por defecto ./data) y PULSO_S3_* si los archivos están en S3.",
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

async function backup(config: CliConfig, io: CliIo, now: number) {
	const r = await createBackup(config, { now });
	io.out(`Copia creada en ${r.dir} (${size(r.bytes)}).`);
	// Logos are files in the file store, like attachments: on disk they go with `files/`.
	const db = "la base de datos (con los ajustes y la apariencia)";
	if (config.s3) {
		io.out(`Incluye ${db}${r.secretKey ? " y secret.key" : ""}.`);
		io.out(
			`NO incluye los archivos adjuntos ni los logos: están en S3, en ${bucketOf(config.s3)}. Copia ese bucket aparte con la herramienta de tu proveedor.`,
		);
	} else {
		io.out(
			`Incluye ${db}${r.secretKey ? ", secret.key" : ""} y ${plural(r.files, "archivo", "archivos")} (adjuntos y logos).`,
		);
	}
	if (!r.secretKey)
		io.out(
			`Aviso: la copia va sin secret.key (no existe en ${config.dataDir}). Tras restaurarla, Pulso creará una clave nueva y pausará los webhooks de agentes hasta que se rote su secreto.`,
		);
	for (const w of r.warnings) io.out(`Aviso: ${w}.`);
	io.out(
		`Se guardan las ${KEEP_FULL_BACKUPS} copias completas más recientes en ${join(config.dataDir, "backups")}.`,
	);
}

async function restore(config: CliConfig, io: CliIo, now: number, dir: string) {
	const { previous, manifest, warnings } = await restoreBackup(config, dir, {
		now,
	});
	io.out(
		`Copia del ${manifest.createdAt} (Pulso ${manifest.version}) restaurada en ${config.dataDir}.`,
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

/** Runs one command; resolves with the exit code (0 ok, 1 failed, 2 usage). */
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
	if (command === "backup" && rest.length > 0)
		return usage("pulso backup no lleva argumentos.");
	if (command === "restore" && rest.length !== 1)
		return usage(
			"Indica la carpeta de la copia: pulso restore <carpeta> (por ejemplo /data/backups/20261115-100000).",
		);
	try {
		const config = loadCliConfig(env);
		const now = io.now?.() ?? Date.now();
		if (command === "backup") await backup(config, io, now);
		else await restore(config, io, now, rest[0] as string);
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
