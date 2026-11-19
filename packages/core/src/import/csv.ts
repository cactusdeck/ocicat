/**
 * A streaming CSV reader (RFC 4180, tolerant): quoted cells with doubled
 * quotes, separators and line breaks inside them; CRLF, LF or a lone CR
 * between records; a leading BOM; blank lines skipped. Without a delimiter
 * it reads the header line and picks ";" when it has more semicolons than
 * commas outside quotes (spreadsheets saved with a Spanish locale).
 */

type Delimiter = "," | ";";

export async function* parseCsv(
	chunks: AsyncIterable<string>,
	opts: { delimiter?: Delimiter } = {},
): AsyncIterable<string[]> {
	const parser = new CsvParser();
	const sniffer = opts.delimiter ? null : new DelimiterSniffer();
	/** The input held back until the header line shows the delimiter. */
	const held: string[] = [];
	let started = false;
	let first = true;

	for await (const chunk of chunks) {
		let text = chunk;
		if (first && text.length > 0) {
			first = false;
			if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
		}
		if (!started) {
			const delimiter = opts.delimiter ?? sniffer?.feed(text) ?? null;
			if (delimiter === null) {
				held.push(text);
				continue;
			}
			started = true;
			parser.delimiter = delimiter;
			held.push(text);
			text = held.join("");
			held.length = 0;
		}
		yield* parser.feed(text);
	}
	if (!started) {
		parser.delimiter = opts.delimiter ?? sniffer?.end() ?? ",";
		yield* parser.feed(held.join(""));
	}
	yield* parser.end();
}

/**
 * Finds the delimiter of the header line as its text arrives: ";" when it has
 * more semicolons than commas outside quotes, else ",". Each character is
 * looked at once, however the input is cut.
 */
class DelimiterSniffer {
	private inQuotes = false;
	private commas = 0;
	private semicolons = 0;

	/** The delimiter once the header line has ended in `text`, else null. */
	feed(text: string): Delimiter | null {
		for (let i = 0; i < text.length; i++) {
			const c = text[i];
			if (c === '"') this.inQuotes = !this.inQuotes;
			else if (this.inQuotes) continue;
			else if (c === ",") this.commas++;
			else if (c === ";") this.semicolons++;
			else if (c === "\n" || c === "\r") return this.end();
		}
		return null;
	}

	/** The delimiter when the whole input was the header line. */
	end(): Delimiter {
		return this.semicolons > this.commas ? ";" : ",";
	}
}

/** Where the parser is inside the current cell. */
const State = {
	/** At the start of a cell. */
	CellStart: 0,
	/** Inside a cell without quotes. */
	Plain: 1,
	/** Inside a quoted cell. */
	Quoted: 2,
	/** Just read a quote inside a quoted cell: it closes the cell or doubles. */
	QuoteInQuoted: 3,
} as const;
type State = (typeof State)[keyof typeof State];

class CsvParser {
	delimiter: Delimiter = ",";
	private state: State = State.CellStart;
	private cell = "";
	private record: string[] = [];
	/** The last record ended on a CR: a following LF belongs to it. */
	private afterCR = false;

	*feed(text: string): Generator<string[]> {
		const d = this.delimiter;
		let i = 0;
		const n = text.length;
		while (i < n) {
			const c = text[i] as string;
			if (this.afterCR) {
				this.afterCR = false;
				if (c === "\n") {
					i++;
					continue;
				}
			}
			switch (this.state) {
				case State.Quoted: {
					const q = text.indexOf('"', i);
					if (q === -1) {
						this.cell += text.slice(i);
						i = n;
					} else {
						this.cell += text.slice(i, q);
						this.state = State.QuoteInQuoted;
						i = q + 1;
					}
					continue;
				}
				case State.QuoteInQuoted:
					if (c === '"') {
						this.cell += '"';
						this.state = State.Quoted;
						i++;
						continue;
					}
					// The quoted part is over; anything else continues as plain text.
					this.state = State.Plain;
					break;
				case State.CellStart:
					if (c === '"') {
						this.state = State.Quoted;
						i++;
						continue;
					}
					this.state = State.Plain;
					break;
				case State.Plain:
					break;
			}
			// Plain: take everything up to the next delimiter or line break.
			let j = i;
			while (j < n) {
				const x = text[j];
				if (x === d || x === "\n" || x === "\r") break;
				j++;
			}
			this.cell += text.slice(i, j);
			i = j;
			if (j === n) break;
			const x = text[j];
			i = j + 1;
			if (x === d) {
				this.endCell();
				continue;
			}
			if (x === "\r") this.afterCR = true;
			const record = this.endRecord();
			if (record) yield record;
		}
	}

	*end(): Generator<string[]> {
		if (this.state === State.CellStart && this.record.length === 0) return;
		const record = this.endRecord();
		if (record) yield record;
	}

	private endCell() {
		this.record.push(this.cell);
		this.cell = "";
		this.state = State.CellStart;
	}

	/** The finished record, or null for a blank line. */
	private endRecord(): string[] | null {
		this.endCell();
		const record = this.record;
		this.record = [];
		if (record.length === 1 && record[0] === "") return null;
		return record;
	}
}

/**
 * Column lookup by name: case and surrounding spaces do not matter, and a
 * name may repeat (Jira writes one "Labels" or "Comment" column per value).
 */
export class CsvHeader {
	private readonly columns = new Map<string, number[]>();

	constructor(names: readonly string[]) {
		names.forEach((name, i) => {
			const key = CsvHeader.key(name);
			const list = this.columns.get(key);
			if (list) list.push(i);
			else this.columns.set(key, [i]);
		});
	}

	private static key(name: string): string {
		return name.trim().toLowerCase();
	}

	has(name: string): boolean {
		return this.columns.has(CsvHeader.key(name));
	}

	/** The first non-empty value (trimmed) of the first of `names` that has one, or "". */
	get(row: readonly string[], names: string | readonly string[]): string {
		for (const name of typeof names === "string" ? [names] : names) {
			const [first] = this.all(row, name);
			if (first !== undefined) return first;
		}
		return "";
	}

	/** Every cell (trimmed) of a column, empty ones included, in order. */
	cells(row: readonly string[], name: string): string[] {
		return (this.columns.get(CsvHeader.key(name)) ?? []).map(
			(i) => row[i]?.trim() ?? "",
		);
	}

	/** Every non-empty value (trimmed) of a column, in order. */
	all(row: readonly string[], name: string): string[] {
		return this.cells(row, name).filter((value) => value !== "");
	}
}
