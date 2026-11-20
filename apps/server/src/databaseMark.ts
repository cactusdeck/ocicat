import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Ctx,
	claimInstallationId,
	type Dialect,
	hasStoredFiles,
	installationId,
} from "@cactusdeck/pulso-core";
import type { Config } from "./config";

// The data directory keeps the files of ONE database: attachments, logos and
// board backgrounds live in `files/` (or the S3 bucket), their rows in the
// database. Opened with another database (SQLite after PostgreSQL, a new
// PostgreSQL database, someone else's pulso.db), the orphan sweep would
// delete every one of them a minute after the boot. So the data directory
// says whose it is: `database.json` = the dialect and the installation id the
// database itself keeps (`instance_settings`), never where the database is
// nor its password. A boot that does not match refuses to start, unless
// `PULSO_ADOPT_DATABASE=1` says to hand the directory to the new database.

/** The mark's file, in the data directory. `pulso restore` sets it aside with the rest. */
export const DATABASE_MARK = "database.json";

type Mark = { dialect: Dialect; installationId: string };

const NAMES: Record<Dialect, string> = {
	sqlite: "SQLite",
	postgres: "PostgreSQL",
};

const markFile = (config: Pick<Config, "dataDir">) =>
	join(config.dataDir, DATABASE_MARK);

/** The mark, `null` when there is none, or `"damaged"` when it cannot be read. */
function readMark(config: Pick<Config, "dataDir">): Mark | null | "damaged" {
	let raw: string;
	try {
		raw = readFileSync(markFile(config), "utf8");
	} catch (err) {
		if ((err as { code?: unknown }).code === "ENOENT") return null;
		return "damaged";
	}
	try {
		const v = JSON.parse(raw) as Partial<Mark>;
		if (
			(v.dialect === "sqlite" || v.dialect === "postgres") &&
			typeof v.installationId === "string"
		)
			return { dialect: v.dialect, installationId: v.installationId };
	} catch {
		// damaged
	}
	return "damaged";
}

/** Written whole (a temporary file renamed over it), readable only by Pulso. */
function writeMark(config: Pick<Config, "dataDir">, mark: Mark): void {
	const file = markFile(config);
	const partial = `${file}.tmp`;
	writeFileSync(partial, `${JSON.stringify(mark, null, 2)}\n`, {
		mode: 0o600,
	});
	renameSync(partial, file);
}

const ADOPT =
	"Si de verdad quieres que esta carpeta pase a la base nueva (los archivos de la otra instalación se borrarán), arranca una vez con PULSO_ADOPT_DATABASE=1 y quítala después.";

const WHY =
	"Pulso no arranca: con una base que no es la suya, la limpieza borraría como huérfanos los adjuntos, logos y fondos de esta carpeta.";

/** How to go back to the database the directory belongs to. */
const goBack = (to: Dialect) =>
	to === "sqlite"
		? "Si no querías cambiar de base, quita PULSO_DATABASE_URL (con el compose de Pulso, la línea COMPOSE_FILE=docker-compose.postgres.yml del .env) y vuelve a arrancar."
		: "Si no querías cambiar de base, vuelve a poner PULSO_DATABASE_URL como estaba (con el compose de Pulso, la línea COMPOSE_FILE=docker-compose.postgres.yml del .env).";

/**
 * Before opening the database: why this boot must not touch it, or `null`.
 * A data directory marked for the other dialect, or holding a SQLite
 * installation from before the mark when PostgreSQL is configured, refuses
 * without connecting (no pulso.db is created, no database is migrated).
 * `where` names the database without its password.
 */
export function markRefusalBeforeOpening(
	config: Pick<Config, "dataDir" | "database" | "adoptDatabase">,
	where: string,
): string | null {
	if (config.adoptDatabase) return null;
	const now = config.database.dialect;
	const mark = readMark(config);
	if (mark === "damaged")
		return `No se puede leer ${markFile(config)}, que dice de qué base de datos son los archivos de ${config.dataDir}. Pulso no arranca para no borrarlos como huérfanos si no son de ${where}. Si esta carpeta es de esta base, arranca una vez con PULSO_ADOPT_DATABASE=1 (vuelve a escribir el archivo) y quítala después.`;
	if (mark !== null && mark.dialect !== now)
		return `La carpeta de datos ${config.dataDir} es de una instalación de Pulso con ${NAMES[mark.dialect]} (lo dice ${markFile(config)}), y ahora Pulso arranca con ${NAMES[now]} (${where}). ${WHY} ${goBack(mark.dialect)} Una instalación nueva con ${NAMES[now]} necesita otra carpeta de datos (otro volumen). ${ADOPT}`;
	if (
		mark === null &&
		now === "postgres" &&
		existsSync(join(config.dataDir, "pulso.db"))
	)
		return `En la carpeta de datos ${config.dataDir} hay una instalación de Pulso con SQLite (${join(config.dataDir, "pulso.db")}), y ahora Pulso arranca con PostgreSQL (${where}). Pulso no pasa los datos de SQLite a PostgreSQL. ${WHY} ${goBack("sqlite")} Una instalación nueva con PostgreSQL necesita otra carpeta de datos (otro volumen). ${ADOPT}`;
	return null;
}

/**
 * After opening and migrating: checks the database against the mark and
 * writes the mark when it is missing (an installation from before it: no
 * word), when the database is new and the directory has no files, or with
 * `PULSO_ADOPT_DATABASE=1` (said in the log). Returns why the server must
 * not start (a different database, or an empty one while the directory has
 * files), or `null`.
 */
export async function settleDatabaseMark(
	ctx: Ctx,
	config: Pick<Config, "dataDir" | "database" | "adoptDatabase">,
	opts: { where: string; log: (line: string) => void },
): Promise<string | null> {
	const dialect = config.database.dialect;
	const own = await installationId(ctx);
	const take = async () => {
		const id = own ?? (await claimInstallationId(ctx, randomUUID()));
		writeMark(config, { dialect, installationId: id });
	};
	const mark = readMark(config);
	if (config.adoptDatabase) {
		await take();
		opts.log(
			`PULSO_ADOPT_DATABASE=1: la carpeta de datos ${config.dataDir} pasa a ser de ${opts.where}. Los archivos de otra instalación que queden en ella se borrarán como huérfanos cuando esta base tenga datos. Quita la variable antes del próximo arranque.`,
		);
		return null;
	}
	// markRefusalBeforeOpening already refused a damaged mark or another dialect.
	if (mark === null || mark === "damaged") {
		await take();
		return null;
	}
	if (own === mark.installationId) return null;
	if (own !== null)
		return `La carpeta de datos ${config.dataDir} es de otra base de datos: ${opts.where} no es la base con la que se usó (lo dice ${markFile(config)}). ${WHY} Vuelve a poner la base de antes, o usa otra carpeta de datos (otro volumen) para esta. ${ADOPT}`;
	if (await hasStoredFiles(ctx))
		return `La base de datos ${opts.where} es nueva o está vacía, pero la carpeta de datos ${config.dataDir} tiene archivos de una instalación anterior (lo dice ${markFile(config)}). ${WHY} Si te equivocaste de base, vuelve a poner la de antes (con PostgreSQL, si restauras un volcado, hazlo con pg_restore antes de arrancar Pulso). Una instalación nueva necesita otra carpeta de datos (otro volumen). ${ADOPT}`;
	await take();
	return null;
}
