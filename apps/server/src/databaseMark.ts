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
} from "@ocicat/core";
import type { Config } from "./config";

// The data directory keeps the files of ONE database: attachments, logos and
// board backgrounds live in `files/` (or the S3 bucket), their rows in the
// database. Opened with another database (SQLite after PostgreSQL, a new
// PostgreSQL database, someone else's ocicat.db), the orphan sweep would
// delete every one of them a minute after the boot. So the data directory
// says whose it is: `database.json` = the dialect and the installation id the
// database itself keeps (`instance_settings`), never where the database is
// nor its password. A boot that does not match refuses to start, unless
// `OCICAT_ADOPT_DATABASE=<code>` carries the one-shot code the refusal gave:
// then the directory passes to the database it opens. The code is a hash of
// the database being opened, the mark as it is now and a random nonce kept
// in the data directory from the first refusal until the adoption (or a
// boot that needs none), which deletes it: a code left in the environment
// never matches again, whatever happens to the mark later.

/** The mark's file, in the data directory. `ocicat restore` sets it aside with the rest. */
export const DATABASE_MARK = "database.json";

/**
 * The nonce of the adoption codes, in the data directory (mode 0600). Not
 * among what `ocicat restore` sets aside: it is about this folder, not a copy.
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

/** Written whole (a temporary file renamed over it), readable only by Ocicat. */
function writeMark(config: Pick<Config, "dataDir">, mark: Mark): void {
	const file = markFile(config);
	const partial = `${file}.tmp`;
	writeFileSync(partial, `${JSON.stringify(mark, null, 2)}\n`, {
		mode: 0o600,
	});
	renameSync(partial, file);
}

const WHY =
	"Ocicat will not start: with a database that is not its own, the cleanup would delete the attachments, logos and backgrounds in this folder as orphans.";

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
	`Also, ${nonceFile(config)} cannot be written, and Ocicat needs it to give a one-time code for OCICAT_ADOPT_DATABASE: until it can (check the permissions of the data folder), no value adopts the folder.`;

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
 * The deliberate way out: the code to put in OCICAT_ADOPT_DATABASE, and why a
 * value already there did not count.
 */
function adoptHint(code: string, given: string | null): string {
	const wrong =
		given === null
			? ""
			: `OCICAT_ADOPT_DATABASE=${shown(given)} is not the code for this case, so Ocicat adopts nothing. `;
	return `${wrong}If you really want this folder to move to the database being opened now (the files of the other installation will be deleted), start once with OCICAT_ADOPT_DATABASE=${code}. That code only works for this case: after that start the variable does nothing, remove it.`;
}

/** Ocicat already migrated the PostgreSQL database it refused: how to restore a dump into it. */
const RESTORE_HINT =
	"If what is missing is restoring the PostgreSQL database: Ocicat already created its tables in it, so empty it (dropdb and createdb) and restore the dump with pg_restore before starting again, as docs/install/postgresql.md explains (Backups → Restore).";

/** How to go back to the database the directory belongs to. */
const goBack = (to: Dialect) =>
	to === "sqlite"
		? "If you did not mean to change databases, remove OCICAT_DATABASE_URL (with Ocicat's compose, the COMPOSE_FILE=docker-compose.postgres.yml line of .env) and start again."
		: "If you did not mean to change databases, set OCICAT_DATABASE_URL back as it was (with Ocicat's compose, the COMPOSE_FILE=docker-compose.postgres.yml line of .env).";

type MarkConfig = Pick<Config, "dataDir" | "database" | "adoptDatabase" | "s3">;

/** The data directory marked for the other dialect: what the boot says. */
const otherDialect = (config: MarkConfig, mark: Mark, where: string) => {
	const now = config.database.dialect;
	return `The data folder ${config.dataDir} belongs to an Ocicat installation with ${NAMES[mark.dialect]} (${markFile(config)} says so), and Ocicat is now starting with ${NAMES[now]} (${where}). ${WHY} ${goBack(mark.dialect)} A new installation with ${NAMES[now]} needs another data folder (another volume).`;
};

/**
 * Before opening the database: why this boot must not touch it, or `null`.
 * A data directory marked for the other dialect refuses without connecting
 * (no ocicat.db is created, no database is migrated), unless
 * OCICAT_ADOPT_DATABASE carries its adoption code. Everything else is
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
		? `the S3 storage (bucket ${config.s3.bucket}, prefix ${config.s3.prefix || "(none)"})`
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
 * Each refusal gives the one-shot code OCICAT_ADOPT_DATABASE must carry to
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
		problem = `Cannot read ${markFile(config)}, which says which database the files in ${config.dataDir} belong to. Ocicat will not start, so as not to delete them as orphans if they do not belong to ${opts.where}. If this folder belongs to this database, you can also delete that file and start again.`;
	else if (mark === null) {
		if (dialect === "postgres" && existsSync(join(config.dataDir, "ocicat.db")))
			problem = `The data folder ${config.dataDir} holds an Ocicat installation with SQLite (${join(config.dataDir, "ocicat.db")}), and Ocicat is now starting with PostgreSQL (${opts.where}). Ocicat does not move data from SQLite to PostgreSQL. ${WHY} ${goBack("sqlite")} A new installation with PostgreSQL needs another data folder (another volume).`;
		else if (!(await hasPeople(ctx)) && (await hasStoredFiles(ctx)))
			problem = `The database ${opts.where} is new or empty, but ${storeOf(config)} already holds files from another installation (and ${config.dataDir} has no ${DATABASE_MARK}: the data folder is new). ${WHY} This happens when a new installation uses the same S3 bucket and prefix as another (use another bucket or change OCICAT_S3_PREFIX), or when the files are restored with ocicat restore --files-only before the database.${restoreHint}`;
	} else if (mark.dialect !== dialect)
		// Only reachable with its code: markRefusalBeforeOpening refused otherwise.
		problem = otherDialect(config, mark, opts.where);
	else if (own !== mark.installationId) {
		if (own !== null)
			problem = `The data folder ${config.dataDir} belongs to another database: ${opts.where} is not the database it was used with (${markFile(config)} says so). ${WHY} Put the previous database back, or use another data folder (another volume) for this one.`;
		else if (await hasStoredFiles(ctx))
			problem = `The database ${opts.where} is new or empty, but ${storeOf(config)} holds files from an earlier installation (${markFile(config)} says so). ${WHY} If you picked the wrong database, put the previous one back.${restoreHint} A new installation needs another data folder (another volume).`;
	}

	if (problem === null) {
		if (mark === null || mark === "damaged" || own !== mark.installationId)
			await take();
		// Codes shown by earlier refusals die too: a later one gets a new nonce.
		try {
			rmSync(nonceFile(config), { force: true });
		} catch {
			opts.log(
				`${nonceFile(config)} could not be deleted: delete it by hand so that OCICAT_ADOPT_DATABASE codes already given stop working.`,
			);
		}
		if (adopt !== null)
			opts.log(
				`OCICAT_ADOPT_DATABASE does nothing any more: the data folder ${config.dataDir} belongs to ${opts.where}. Remove it.`,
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
		return `${problem} ${nonceFile(config)} could not be deleted to retire the code, so Ocicat does not adopt the folder: check the permissions of the data folder.`;
	}
	await take();
	opts.log(
		`OCICAT_ADOPT_DATABASE: the data folder ${config.dataDir} now belongs to ${opts.where}. Files of another installation left in it will be deleted as orphans once this database has data. The variable does nothing any more: remove it.`,
	);
	return null;
}
