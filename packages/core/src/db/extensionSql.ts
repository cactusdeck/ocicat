import type { Text } from "@cactusdeck/pulso-shared";
import type { Dialect } from "./dialect";

// What an extension's migration may say. Every chunk (between drizzle-kit's
// breakpoints) is one statement whose head is on this list, and every table,
// index or sequence it creates, alters, renames, drops or writes is the
// extension's own:
//
//   CREATE TABLE [IF NOT EXISTS] <own> ( … )
//   CREATE [UNIQUE] INDEX [IF NOT EXISTS] <own> ON <own> …
//   ALTER TABLE <own> ADD | DROP | ALTER | RENAME …
//   DROP TABLE | INDEX [IF EXISTS] <own>, …
//   INSERT INTO | UPDATE | DELETE FROM <own> … (SQLite: OR …, REPLACE INTO)
//   PRAGMA foreign_keys=OFF | ON (SQLite, what a drizzle-kit rebuild writes)
//
// Anything else is refused, views and triggers included: they would depend on
// Community's tables, or change them. So is a foreign key to a table that is
// not the extension's. A foreign key, view or trigger of a module would break
// a later rebuild of the parent by Community, or cascade into its rows.
//
// It reads the SQL enough to tell code from comments, literals and quoted
// names. It is not a parser and not a sandbox: the module is signed and
// trusted, and what a statement reads or which functions it calls is not
// looked at.

type Token = {
	/** `word`: a bare identifier or keyword, in lower case; `name`: a quoted one. */
	kind: "word" | "name" | "literal" | "other";
	text: string;
};

/** A chunk of a migration, checked. */
export type ExtensionStatement = {
	sql: string;
	/** The tables it drops. */
	drops: string[];
};

/** An extension's migration, checked: what to run, in order. */
export type ExtensionMigration = {
	statements: ExtensionStatement[];
	/**
	 * It may replace a table: it names one (CREATE TABLE, RENAME TO), copies
	 * rows or carries a rebuild's `PRAGMA foreign_keys=OFF` (never run). What
	 * it drops is then looked at for cascades (see `migrateExtension`).
	 */
	replaces: boolean;
};

/** Why a migration is refused, worded for people. */
export class RefusedSql extends Error {
	readonly text: Text;

	constructor(why: Text) {
		super(why.en);
		this.text = why;
	}
}

const refuse = (why: Text): never => {
	throw new RefusedSql(why);
};

/** Lower case as both databases fold names: ASCII only. */
const fold = (text: string) =>
	text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

// Only what both databases take for a space: any other character above ASCII
// is part of a name.
const SPACE = /[ \t\n\r\f\v]+/y;
const WORD = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/y;
// Hex and exponent included, so that the keyword after one is a word.
const NUMBER =
	/0[xX][0-9A-Fa-f]+|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y;

function tokensOf(sql: string, dialect: Dialect): Token[] {
	// SQLite stops reading at a NUL and takes a BOM for a space.
	if (sql.includes("\u0000") || sql.includes("\uFEFF"))
		refuse({
			es: "lleva un carácter NUL o BOM",
			en: "has a NUL or BOM character",
		});
	const pg = dialect === "postgres";
	const out: Token[] = [];
	let i = 0;
	const matchAt = (pattern: RegExp): string | null => {
		pattern.lastIndex = i;
		return pattern.exec(sql)?.[0] ?? null;
	};
	const unclosed = () =>
		refuse({
			es: "deja un literal o comentario sin cerrar",
			en: "leaves a literal or comment unclosed",
		});
	/** The text up to `close`, which doubled stands for itself. */
	const quoted = (close: string, doubles = true): string => {
		let text = "";
		let at = i + 1;
		for (;;) {
			const end = sql.indexOf(close, at);
			if (end === -1) unclosed();
			text += sql.slice(at, end);
			if (doubles && sql[end + 1] === close) {
				text += close;
				at = end + 2;
				continue;
			}
			i = end + 1;
			return text;
		}
	};
	const nameOf = (text: string) => (pg ? text : fold(text));

	while (i < sql.length) {
		const space = matchAt(SPACE);
		if (space !== null) {
			i += space.length;
			continue;
		}
		const char = sql.charAt(i);
		if (sql.startsWith("--", i)) {
			const end = sql.slice(i).search(pg ? /[\r\n]/ : /\n/);
			i = end === -1 ? sql.length : i + end;
		} else if (sql.startsWith("/*", i)) {
			// PostgreSQL nests block comments, SQLite does not.
			let depth = 1;
			i += 2;
			while (depth > 0) {
				if (i >= sql.length) unclosed();
				if (sql.startsWith("*/", i)) {
					depth--;
					i += 2;
				} else if (pg && sql.startsWith("/*", i)) {
					depth++;
					i += 2;
				} else i++;
			}
		} else if (char === "'") {
			out.push({ kind: "literal", text: quoted("'") });
		} else if (char === '"' || (!pg && char === "`")) {
			out.push({ kind: "name", text: nameOf(quoted(char)) });
		} else if (!pg && char === "[") {
			out.push({ kind: "name", text: nameOf(quoted("]", false)) });
		} else {
			const dollar = pg && char === "$" ? matchAt(DOLLAR_TAG) : null;
			if (dollar !== null) {
				const end = sql.indexOf(dollar, i + dollar.length);
				if (end === -1) unclosed();
				out.push({ kind: "literal", text: sql.slice(i + dollar.length, end) });
				i = end + dollar.length;
				continue;
			}
			const word = matchAt(WORD);
			if (word !== null) {
				i += word.length;
				// Its backslash escapes would need a second reading of every literal.
				if (pg && fold(word) === "e" && sql.charAt(i) === "'")
					refuse({
						es: "usa un literal E'…'; escríbelo como '…' o $$…$$",
						en: "uses an E'…' literal; write it as '…' or $$…$$",
					});
				// Its escapes would need decoding to know whose the name is.
				if (pg && fold(word) === "u" && sql.startsWith('&"', i))
					refuse({
						es: 'usa un nombre U&"…"; escríbelo como "…"',
						en: 'uses a U&"…" name; write it as "…"',
					});
				out.push({ kind: "word", text: fold(word) });
				continue;
			}
			// A number ends where a name starts: `1REFERENCES` is two tokens.
			const text = matchAt(NUMBER) ?? char;
			// SQLite reads `$a(…)` and `#a(…)` as one variable, quotes and all.
			if (!pg && "$@:?#".includes(text))
				refuse({
					es: "usa un parámetro ($, @, :, ? o #), que una migración no tiene",
					en: "uses a parameter ($, @, :, ? or #), which a migration does not have",
				});
			i += text.length;
			// PostgreSQL 14 has no hex: there `0xa$$` is 0 and the name `xa$$`.
			if (pg && /^0x/i.test(text) && sql.charAt(i) === "$")
				refuse({
					es: "pega un $ a un número hexadecimal; sepáralos con un espacio",
					en: "joins a $ to a hexadecimal number; separate them with a space",
				});
			out.push({ kind: "other", text });
		}
	}
	return out;
}

/** Checks one statement; returns the tables it drops. */
function checkStatement(
	t: readonly Token[],
	dialect: Dialect,
	prefix: string,
): string[] {
	const pg = dialect === "postgres";
	let at = 0;
	const isWord = (i: number, ...words: string[]) => {
		const token = t[i];
		return token?.kind === "word" && words.includes(token.text);
	};
	const isMark = (i: number, mark: string) => {
		const token = t[i];
		return token?.kind === "other" && token.text === mark;
	};
	/** Moves past `words` when they come next, all of them in that order. */
	const take = (...words: string[]): boolean => {
		if (!words.every((word, n) => isWord(at + n, word))) return false;
		at += words.length;
		return true;
	};
	const own = (name: string) =>
		name.startsWith(prefix) || (!pg && name.startsWith(`__new_${prefix}`));
	/** The name at `i`, as written, qualified or not. */
	const shown = (i: number) => {
		let text = t[i]?.text ?? "";
		for (let n = i + 1; isMark(n, "."); n += 2)
			text += `.${t[n + 1]?.text ?? ""}`;
		return text;
	};
	const isOwn = (i: number) => {
		const token = t[i];
		return (
			(token?.kind === "word" || token?.kind === "name") &&
			own(token.text) &&
			!isMark(i + 1, ".")
		);
	};
	const mustBeOwn = (i: number) => {
		if (!isOwn(i))
			refuse({
				es: `nombra «${shown(i)}», que no es del módulo (solo ${prefix}*)`,
				en: `names “${shown(i)}”, which is not the module's (only ${prefix}*)`,
			});
	};
	/** Names that a table definition or change brings along. */
	const checkDefinition = () => {
		for (let i = at; i < t.length; i++) {
			if (isWord(i, "references")) {
				let target = i + 1;
				// drizzle-kit writes "public"."<table>" here, and only here.
				if (pg && t[target]?.text === "public" && isMark(target + 1, "."))
					target += 2;
				if (!isOwn(target))
					refuse({
						es: `declara REFERENCES a «${shown(i + 1)}», que no es una tabla del módulo: guarda su id en una columna sin clave foránea y limpia con oyentes o mantenimiento`,
						en: `declares REFERENCES to “${shown(i + 1)}”, which is not a table of the module: keep its id in a column without a foreign key and clean up with listeners or maintenance`,
					});
			}
			if (!pg) continue;
			// These two name a relation of their own: an index, a sequence.
			if (
				isWord(i, "constraint") &&
				isWord(i + 2, "unique", "primary", "exclude")
			)
				mustBeOwn(i + 1);
			if (isWord(i, "sequence") && isWord(i + 1, "name")) mustBeOwn(i + 2);
		}
	};
	/** The first two words, as the refusal names them. */
	const headOf = () =>
		t
			.slice(0, 2)
			.map((token) => token.text.toUpperCase())
			.join(" ");
	const notAllowed = () => {
		const head = headOf();
		return refuse({
			es: `no admite «${head}»: solo CREATE TABLE o INDEX, ALTER TABLE, DROP TABLE o INDEX, INSERT, UPDATE y DELETE sobre tablas ${prefix}*`,
			en: `does not allow “${head}”: only CREATE TABLE or INDEX, ALTER TABLE, DROP TABLE or INDEX, INSERT, UPDATE and DELETE on ${prefix}* tables`,
		});
	};
	/** The bracket depth after the token at `i`. */
	const depthAfter = (depth: number, i: number) => {
		if (isMark(i, "(") || isMark(i, "[")) return depth + 1;
		if (isMark(i, ")") || isMark(i, "]")) return depth - 1;
		return depth;
	};

	if (take("create", "table")) {
		take("if", "not", "exists");
		mustBeOwn(at);
		at++;
		if (!isMark(at, "("))
			refuse({
				es: "solo admite CREATE TABLE con su lista de columnas",
				en: "only allows CREATE TABLE with its list of columns",
			});
		checkDefinition();
		let depth = 0;
		for (let i = at; i < t.length; i++) {
			// PostgreSQL takes `(columns) AS <query>`, whose WITH may write.
			if (depth === 0 && isWord(i, "as"))
				refuse({
					es: "no admite CREATE TABLE … AS: solo la lista de columnas",
					en: "does not allow CREATE TABLE … AS: only the list of columns",
				});
			if (pg && depth === 0 && isWord(i, "inherits"))
				refuse({
					es: "no admite INHERITS: la tabla dependería de otra",
					en: "does not allow INHERITS: the table would depend on another",
				});
			depth = depthAfter(depth, i);
		}
		return [];
	}
	if (take("create", "index") || take("create", "unique", "index")) {
		take("if", "not", "exists");
		mustBeOwn(at);
		at++;
		if (!take("on"))
			refuse({
				es: "no entiende ese CREATE INDEX",
				en: "does not understand that CREATE INDEX",
			});
		if (pg) take("only");
		mustBeOwn(at);
		return [];
	}
	if (take("alter", "table")) {
		if (pg) {
			take("if", "exists");
			take("only");
		}
		mustBeOwn(at);
		at++;
		checkDefinition();
		// PostgreSQL takes several actions, separated by commas.
		let depth = 0;
		for (let i = at; i < t.length; i++) {
			if (i === at || (depth === 0 && isMark(i - 1, ","))) {
				if (!isWord(i, "add", "drop", "alter", "rename"))
					refuse({
						es: "en ALTER TABLE solo admite ADD, DROP, ALTER y RENAME",
						en: "only allows ADD, DROP, ALTER and RENAME in ALTER TABLE",
					});
				if (isWord(i, "rename") && isWord(i + 1, "to")) mustBeOwn(i + 2);
				if (pg && isWord(i, "rename") && isWord(i + 1, "constraint"))
					mustBeOwn(i + 4);
			}
			depth = depthAfter(depth, i);
		}
		return [];
	}
	if (take("drop", "table") || take("drop", "index")) {
		const table = isWord(1, "table");
		take("if", "exists");
		const names: string[] = [];
		for (;;) {
			mustBeOwn(at);
			names.push(t[at]?.text ?? "");
			at++;
			if (!isMark(at, ",")) break;
			at++;
		}
		if (pg && !take("cascade")) take("restrict");
		if (at !== t.length)
			refuse({
				es: "no entiende ese DROP",
				en: "does not understand that DROP",
			});
		return table ? names : [];
	}
	if (take("insert")) {
		// OR ABORT, FAIL, IGNORE, REPLACE or ROLLBACK.
		if (!pg && take("or")) at++;
		if (!take("into")) notAllowed();
		mustBeOwn(at);
		return [];
	}
	if (!pg && take("replace", "into")) {
		mustBeOwn(at);
		return [];
	}
	if (take("update")) {
		if (!pg && take("or")) at++;
		if (pg) take("only");
		mustBeOwn(at);
		return [];
	}
	if (take("delete", "from")) {
		if (pg) take("only");
		mustBeOwn(at);
		return [];
	}
	return notAllowed();
}

/** Whether a checked statement names a table or copies rows into one. */
function namesOrCopies(t: readonly Token[]): boolean {
	const words = t.map((token) => (token.kind === "word" ? token.text : ""));
	const [head, second] = words;
	if (head === "create") return second === "table";
	if (head === "alter")
		return words.some((word, i) => word === "rename" && words[i + 1] === "to");
	return (head === "insert" || head === "replace") && words.includes("from");
}

/**
 * Checks an extension's migration, already cut at its breakpoints (`chunks`),
 * and returns what to run. Throws `RefusedSql` with the reason, before
 * anything ran. A chunk with more than one statement is refused: libSQL would
 * run the first and silently lose the rest. A chunk with only comments, and
 * the two PRAGMA lines of a rebuild (no effect inside a transaction), are
 * not run.
 */
export function readExtensionMigration(
	chunks: readonly string[],
	dialect: Dialect,
	prefix: string,
): ExtensionMigration {
	const statements: ExtensionStatement[] = [];
	let replaces = false;
	for (const sql of chunks) {
		const all = tokensOf(sql, dialect);
		const isEnd = (token: Token) =>
			token.kind === "other" && token.text === ";";
		if (all.every(isEnd)) continue;
		const end = all.findIndex(isEnd);
		const first = end === -1 ? all : all.slice(0, end);
		const several = () =>
			refuse({
				es: "lleva más de una sentencia en un trozo: sepáralas con --> statement-breakpoint",
				en: "has more than one statement in a chunk: separate them with --> statement-breakpoint",
			});
		if (first.length === 0) several();
		const pragma =
			dialect === "sqlite" ? first.map((token) => token.text).join(" ") : "";
		const pragmaLine =
			first[0]?.kind === "word" &&
			(pragma === "pragma foreign_keys = off" ||
				pragma === "pragma foreign_keys = on");
		// Checked before counting: a trigger is refused as a trigger, not for
		// the semicolons of its body.
		const drops = pragmaLine ? [] : checkStatement(first, dialect, prefix);
		if (end !== -1 && !all.slice(end).every(isEnd)) several();
		if (pragmaLine) replaces ||= pragma.endsWith("off");
		else {
			replaces ||= namesOrCopies(first);
			statements.push({ sql, drops });
		}
	}
	return { statements, replaces };
}
