import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** A small, anonymized export from `testing/fixtures/import/`. */
export function importFixture(name: string): string {
	return readFileSync(
		fileURLToPath(new URL(`./fixtures/import/${name}`, import.meta.url)),
		"utf8",
	);
}

/** `text` in pieces of `size` characters, as a file read in chunks would arrive. */
export async function* chunked(text: string, size = 7): AsyncIterable<string> {
	for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}

/** Every record of an async iterable, in order. */
export async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
	const out: T[] = [];
	for await (const item of items) out.push(item);
	return out;
}

/** `text` as the byte stream an upload hands to core, in pieces of `size` bytes. */
export function byteStream(
	text: string,
	size = 64 * 1024,
): ReadableStream<Uint8Array> {
	const bytes = new TextEncoder().encode(text);
	let at = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (at >= bytes.byteLength) return controller.close();
			controller.enqueue(bytes.slice(at, at + size));
			at += size;
		},
	});
}

const csvCell = (s: string) =>
	/[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;

/**
 * A Jira "all fields" CSV with `tasks` issues in one project `GEN` (or
 * `projects` of them, `GEN`, `GEN2`…), each with `comments` comments by
 * account `acc-1` (Ana Pérez), created a minute apart in file order.
 * `parent(i)` names the issue number of issue `i`'s parent (a `Parent id`
 * column), `type(i)` its type ("Task" by default).
 */
export function jiraCsv(opts: {
	tasks: number;
	comments?: number;
	projects?: number;
	parent?: (i: number) => number | null;
	type?: (i: number) => string;
}): string {
	const comments = opts.comments ?? 0;
	const projects = opts.projects ?? 1;
	const header = [
		"Summary",
		"Issue key",
		"Issue id",
		"Issue Type",
		"Status",
		"Project key",
		"Project name",
		"Priority",
		"Assignee",
		"Assignee Id",
		"Created",
		"Labels",
		"Description",
		...(opts.parent ? ["Parent id"] : []),
		...Array.from({ length: comments }, () => "Comment"),
	];
	const lines = [header.join(",")];
	const stamp = (minute: number) => {
		const d = new Date(Date.UTC(2024, 1, 1, 0, minute));
		const months = [
			"Jan",
			"Feb",
			"Mar",
			"Apr",
			"May",
			"Jun",
			"Jul",
			"Aug",
			"Sep",
			"Oct",
			"Nov",
			"Dec",
		];
		const h = d.getUTCHours();
		const hour = h % 12 === 0 ? 12 : h % 12;
		return `${String(d.getUTCDate()).padStart(2, "0")}/${months[d.getUTCMonth()]}/${String(d.getUTCFullYear()).slice(2)} ${hour}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
	};
	for (let i = 1; i <= opts.tasks; i++) {
		const p = ((i - 1) % projects) + 1;
		const key = p === 1 ? "GEN" : `GEN${p}`;
		lines.push(
			[
				`Tarea ${i}`,
				`${key}-${i}`,
				String(100000 + i),
				opts.type?.(i) ?? "Task",
				i % 3 === 0 ? "Done" : "To Do",
				key,
				`Generado ${p}`,
				"Medium",
				"Ana Pérez",
				"acc-1",
				stamp(i),
				`etiqueta${i % 5}`,
				`Descripción de la tarea ${i}, con "comillas".`,
				...(opts.parent
					? [((n) => (n === null ? "" : String(100000 + n)))(opts.parent(i))]
					: []),
				...Array.from(
					{ length: comments },
					(_, k) =>
						`${stamp(i + k + 1)};acc-1;Comentario ${k + 1} de la tarea ${i}`,
				),
			]
				.map(csvCell)
				.join(","),
		);
	}
	return `${lines.join("\n")}\n`;
}
