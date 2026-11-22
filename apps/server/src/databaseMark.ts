import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
	existsSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	type Ctx,
	claimInstallationId,
	type Dialect,
	hasPeople,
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
// `PULSO_ADOPT_DATABASE=<code>` carries the one-shot code the refusal gave:
// then the directory passes to the database it opens. The code is a hash of
// the database being opened, the mark as it is now and a random nonce kept
// in the data directory from the first refusal until the adoption (or a
// boot that needs none), which deletes it: a code left in the environment
// never matches again, whatever happens to the mark later.

/** The mark's file, in the data directory. `pulso restore` sets it aside with the rest. */
export const DATABASE_MARK = "database.json";

/**
 * The nonce of the adoption codes, in the data directory (mode 0600). Not
 * among what `pulso restore` sets aside: it is about this folder, not a copy.
 */
export const ADOPT_NONCE = ".adopt-nonce";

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

const WHY =
	"Pulso no arranca: con una base que no es la suya, la limpieza borraría como huérfanos los adjuntos, logos y fondos de esta carpeta.";

/** Values from the environment are shown, but never at length. */
const shown = (value: string) =>
	value.length > 80 ? `${value.slice(0, 80)}…` : value;

/**
 * The state of the mark the adoption code depends on: its installation id,
 * `none`, or the bytes of an unreadable one (a different damage, a different code).
 */
function markState(
	config: Pick<Config, "dataDir">,
	mark: Mark | null | "damaged",
): string {
	if (mark === null) return "none";
	if (mark !== "damaged") return `id:${mark.installationId}`;
	let raw = "";
	try {
		raw = readFileSync(markFile(config), "utf8");
	} catch {
		// unreadable as a file too: the same code for every such boot
	}
	return `damaged:${createHash("sha256").update(raw).digest("hex")}`;
}

/**
 * The one-shot code that adopts the directory for this refusal: the first 12
 * hex characters of sha256(target ":" mark state ":" nonce). `target` is the
 * id of the database being opened or, when the mark is of the other dialect
 * (refused before opening, when that id is not known yet), the dialect and
 * the database it names (`databaseTarget`). The nonce dies with the adoption,
 * so no later refusal can ask for the same code.
 */
export function adoptionCode(
	target: string,
	state: string,
	nonce: string,
): string {
	return createHash("sha256")
		.update(`${target}:${state}:${nonce}`)
		.digest("hex")
		.slice(0, 12);
}

/**
 * The database this boot opens, without any password: the SQLite file, or
 * `user@host:port/database` for PostgreSQL. Known before opening.
 */
function databaseTarget(database: Config["database"]): string {
	if (database.dialect === "sqlite") return `sqlite:${database.path}`;
	const u = new URL(database.url);
	return `postgres:${u.username}@${u.hostname}:${u.port || "5432"}${u.pathname}`;
}

const nonceFile = (config: Pick<Config, "dataDir">) =>
	join(config.dataDir, ADOPT_NONCE);

/**
 * The nonce of this folder's adoption codes, created on first use; `null`
 * when it cannot be written (then no code is given: never a guessable one).
 */
function adoptNonce(config: Pick<Config, "dataDir">): string | null {
	const file = nonceFile(config);
	try {
		const kept = readFileSync(file, "utf8").trim();
		if (/^[0-9a-f]{64}$/.test(kept)) return kept;
	} catch {
		// none yet (or unreadable): make one
	}
	const nonce = randomBytes(32).toString("hex");
	try {
		const partial = `${file}.tmp`;
		writeFileSync(partial, `${nonce}\n`, { mode: 0o600 });
		renameSync(partial, file);
		return nonce;
	} catch {
		return null;
	}
}

/** Without a nonce there is no code: what the refusal says instead. */
const noNonce = (config: Pick<Config, "dataDir">) =>
	`Además, no se puede escribir ${nonceFile(config)}, que Pulso necesita para dar un código de un solo uso para PULSO_ADOPT_DATABASE: hasta que se pueda (revisa los permisos de la carpeta de datos), ningún valor adopta la carpeta.`;

/** The refusal's way out: the code to adopt, or why there is none. */
function adoptOrNothing(
	config: Pick<Config, "dataDir">,
	target: string,
	state: string,
	given: string | null,
): { code: string | null; hint: string } {
	const nonce = adoptNonce(config);
	if (nonce === null) return { code: null, hint: noNonce(config) };
	const code = adoptionCode(target, state, nonce);
	return { code, hint: adoptHint(code, given) };
}

/**
 * The deliberate way out: the code to put in PULSO_ADOPT_DATABASE, and why a
 * value already there did not count.
 */
function adoptHint(code: string, given: string | null): string {
	const wrong =
		given === null
			? ""
			: `PULSO_ADOPT_DATABASE=${shown(given)} no es el código de este caso, así que Pulso no adopta nada. `;
	return `${wrong}Si de verdad quieres que esta carpeta pase a la base que se abre ahora (los archivos de la otra instalación se borrarán), arranca una vez con PULSO_ADOPT_DATABASE=${code}. Ese código solo vale para este caso: después de ese arranque la variable ya no hace nada, quítala.`;
}

/** Pulso already migrated the PostgreSQL database it refused: how to restore a dump into it. */
const RESTORE_HINT =
	"Si lo que falta es restaurar la base de PostgreSQL: Pulso ya creó sus tablas en ella, así que vacíala (dropdb y createdb) y restaura el volcado con pg_restore antes de volver a arrancar, como explica docs/install/postgresql.md (Copias de seguridad → Restaurar).";

/** How to go back to the database the directory belongs to. */
const goBack = (to: Dialect) =>
	to === "sqlite"
		? "Si no querías cambiar de base, quita PULSO_DATABASE_URL (con el compose de Pulso, la línea COMPOSE_FILE=docker-compose.postgres.yml del .env) y vuelve a arrancar."
		: "Si no querías cambiar de base, vuelve a poner PULSO_DATABASE_URL como estaba (con el compose de Pulso, la línea COMPOSE_FILE=docker-compose.postgres.yml del .env).";

type MarkConfig = Pick<Config, "dataDir" | "database" | "adoptDatabase" | "s3">;

/** The data directory marked for the other dialect: what the boot says. */
const otherDialect = (config: MarkConfig, mark: Mark, where: string) => {
	const now = config.database.dialect;
	return `La carpeta de datos ${config.dataDir} es de una instalación de Pulso con ${NAMES[mark.dialect]} (lo dice ${markFile(config)}), y ahora Pulso arranca con ${NAMES[now]} (${where}). ${WHY} ${goBack(mark.dialect)} Una instalación nueva con ${NAMES[now]} necesita otra carpeta de datos (otro volumen).`;
};

/**
 * Before opening the database: why this boot must not touch it, or `null`.
 * A data directory marked for the other dialect refuses without connecting
 * (no pulso.db is created, no database is migrated), unless
 * PULSO_ADOPT_DATABASE carries its adoption code. Everything else is
 * decided after opening, where the database's own id is known.
 * `where` names the database without its password.
 */
export function markRefusalBeforeOpening(
	config: MarkConfig,
	where: string,
): string | null {
	const mark = readMark(config);
	if (mark === null || mark === "damaged") return null;
	if (mark.dialect === config.database.dialect) return null;
	const { code, hint } = adoptOrNothing(
		config,
		`dialect:${databaseTarget(config.database)}`,
		markState(config, mark),
		config.adoptDatabase,
	);
	if (code !== null && config.adoptDatabase === code) return null;
	return `${otherDialect(config, mark, where)} ${hint}`;
}

/** Where the stored files are, for messages: `files/` or the bucket and prefix (never the keys). */
const storeOf = (config: MarkConfig) =>
	config.s3
		? `el almacenamiento S3 (bucket ${config.s3.bucket}, prefijo ${config.s3.prefix || "(ninguno)"})`
		: join(config.dataDir, "files");

/**
 * After opening and migrating: checks the database against the mark. Writes
 * the mark, without a word, when it is missing and nothing is at stake (an
 * installation from before it, or a new one with no stored files) or when the
 * database is new and the directory has no files. Returns why the server must
 * not start, or `null`:
 * - the mark is unreadable, or of the other dialect (adopted on purpose only);
 * - the database is another one (another id);
 * - the database is new or empty (nobody in it) while files are stored;
 * - no mark, PostgreSQL, and a SQLite installation in the directory.
 * Each refusal gives the one-shot code PULSO_ADOPT_DATABASE must carry to
 * adopt (`adoptionCode`). With that value the directory passes to the
 * database (said in the log); a value that matches no refusal does nothing.
 */
export async function settleDatabaseMark(
	ctx: Ctx,
	config: MarkConfig,
	opts: { where: string; log: (line: string) => void },
): Promise<string | null> {
	const dialect = config.database.dialect;
	const adopt = config.adoptDatabase;
	let own = await installationId(ctx);
	const ownId = async () => {
		own ??= await claimInstallationId(ctx, randomUUID());
		return own;
	};
	const take = async () =>
		writeMark(config, { dialect, installationId: await ownId() });
	const mark = readMark(config);
	const restoreHint = dialect === "postgres" ? ` ${RESTORE_HINT}` : "";

	let problem: string | null = null;
	if (mark === "damaged")
		problem = `No se puede leer ${markFile(config)}, que dice de qué base de datos son los archivos de ${config.dataDir}. Pulso no arranca para no borrarlos como huérfanos si no son de ${opts.where}. Si esta carpeta es de esta base, también puedes borrar ese archivo y volver a arrancar.`;
	else if (mark === null) {
		if (dialect === "postgres" && existsSync(join(config.dataDir, "pulso.db")))
			problem = `En la carpeta de datos ${config.dataDir} hay una instalación de Pulso con SQLite (${join(config.dataDir, "pulso.db")}), y ahora Pulso arranca con PostgreSQL (${opts.where}). Pulso no pasa los datos de SQLite a PostgreSQL. ${WHY} ${goBack("sqlite")} Una instalación nueva con PostgreSQL necesita otra carpeta de datos (otro volumen).`;
		else if (!(await hasPeople(ctx)) && (await hasStoredFiles(ctx)))
			problem = `La base de datos ${opts.where} es nueva o está vacía, pero ${storeOf(config)} ya tiene archivos guardados de otra instalación (y ${config.dataDir} no tiene ${DATABASE_MARK}: la carpeta de datos es nueva). ${WHY} Pasa cuando una instalación nueva usa el mismo bucket S3 y el mismo prefijo que otra (usa otro bucket o cambia PULSO_S3_PREFIX), o cuando se restauran los archivos con pulso restore --files-only antes que la base.${restoreHint}`;
	} else if (mark.dialect !== dialect)
		// Only reachable with its code: markRefusalBeforeOpening refused otherwise.
		problem = otherDialect(config, mark, opts.where);
	else if (own !== mark.installationId) {
		if (own !== null)
			problem = `La carpeta de datos ${config.dataDir} es de otra base de datos: ${opts.where} no es la base con la que se usó (lo dice ${markFile(config)}). ${WHY} Vuelve a poner la base de antes, o usa otra carpeta de datos (otro volumen) para esta.`;
		else if (await hasStoredFiles(ctx))
			problem = `La base de datos ${opts.where} es nueva o está vacía, pero ${storeOf(config)} tiene archivos de una instalación anterior (lo dice ${markFile(config)}). ${WHY} Si te equivocaste de base, vuelve a poner la de antes.${restoreHint} Una instalación nueva necesita otra carpeta de datos (otro volumen).`;
	}

	if (problem === null) {
		if (mark === null || mark === "damaged" || own !== mark.installationId)
			await take();
		// Codes shown by earlier refusals die too: a later one gets a new nonce.
		try {
			rmSync(nonceFile(config), { force: true });
		} catch {
			opts.log(
				`No se pudo borrar ${nonceFile(config)}: bórralo a mano para que los códigos de PULSO_ADOPT_DATABASE ya dados no vuelvan a valer.`,
			);
		}
		if (adopt !== null)
			opts.log(
				`PULSO_ADOPT_DATABASE ya no hace nada: la carpeta de datos ${config.dataDir} es de ${opts.where}. Quítala.`,
			);
		return null;
	}
	const target =
		mark !== null && mark !== "damaged" && mark.dialect !== dialect
			? `dialect:${databaseTarget(config.database)}`
			: await ownId();
	const { code, hint } = adoptOrNothing(
		config,
		target,
		markState(config, mark),
		adopt,
	);
	if (code === null || adopt !== code) return `${problem} ${hint}`;
	// The nonce goes first: if it cannot, nothing is adopted (the code would stay valid).
	try {
		rmSync(nonceFile(config), { force: true });
	} catch {
		return `${problem} No se pudo borrar ${nonceFile(config)} para que el código no vuelva a valer, así que Pulso no adopta la carpeta: revisa los permisos de la carpeta de datos.`;
	}
	await take();
	opts.log(
		`PULSO_ADOPT_DATABASE: la carpeta de datos ${config.dataDir} pasa a ser de ${opts.where}. Los archivos de otra instalación que queden en ella se borrarán como huérfanos cuando esta base tenga datos. La variable ya no hace nada: quítala.`,
	);
	return null;
}
