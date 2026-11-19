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
