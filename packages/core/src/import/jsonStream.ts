type Capture = {
	kind: "compound" | "string" | "literal";
	into: "key" | "value" | "item";
	parts: string[];
	/** Open braces and brackets of a compound value. */
	depth: number;
	inString: boolean;
	escaped: boolean;
};

/**
 * Reads one JSON object from decoded text chunks without holding the whole
 * text or its whole tree: each item of a top-level array is parsed on its own
 * and handed to `onItem` (the caller keeps what it needs of it); every other
 * top-level value is parsed and returned in `values`. `arrays` names the
 * top-level arrays seen, in order. Anything that is not one JSON object throws
 * a `SyntaxError`.
 */
export async function readJsonObject(
	chunks: AsyncIterable<string>,
	onItem: (key: string, item: unknown) => void,
): Promise<{ values: Record<string, unknown>; arrays: Set<string> }> {
	const values: Record<string, unknown> = {};
	const arrays = new Set<string>();
	type Phase =
		| "start"
		| "key"
		| "nextKey"
		| "colon"
		| "value"
		| "afterValue"
		| "item"
		| "nextItem"
		| "afterItem"
		| "end";
	let phase = "start" as Phase;
	let key = "";

	// A value being captured: its text so far, and where its scan stands.
	let capture = null as Capture | null;

	const fail = (what: string): never => {
		throw new SyntaxError(`Not a JSON object: ${what}`);
	};
	const parse = (text: string): unknown => {
		try {
			return JSON.parse(text);
		} catch {
			return fail(`bad value ${text.slice(0, 40)}`);
		}
	};
	const begin = (into: "key" | "value" | "item", c: string) => {
		const kind: Capture["kind"] =
			c === "{" || c === "[" ? "compound" : c === '"' ? "string" : "literal";
		capture = {
			kind,
			into,
			parts: [],
			depth: 0,
			inString: false,
			escaped: false,
		};
	};
	const finish = (text: string) => {
		const into = capture?.into;
		capture = null;
		if (into === "key") {
			const k = parse(text);
			if (typeof k !== "string") fail("a key is not a string");
			key = k as string;
			phase = "colon";
		} else if (into === "value") {
			values[key] = parse(text);
			phase = "afterValue";
		} else {
			onItem(key, parse(text));
			phase = "afterItem";
		}
	};
	const isSpace = (c: string) =>
		c === " " || c === "\n" || c === "\r" || c === "\t";

	for await (const chunk of chunks) {
		let i = 0;
		while (i < chunk.length) {
			const cap = capture;
			if (cap) {
				// Scan to the end of the captured value, or of the chunk.
				let end = -1;
				let j = i;
				for (; j < chunk.length; j++) {
					const c = chunk[j];
					if (cap.kind === "literal") {
						if (c === "," || c === "}" || c === "]" || isSpace(c ?? "")) {
							end = j;
							break;
						}
						continue;
					}
					if (cap.inString) {
						if (cap.escaped) cap.escaped = false;
						else if (c === "\\") cap.escaped = true;
						else if (c === '"') {
							cap.inString = false;
							if (cap.kind === "string") {
								end = j + 1;
								break;
							}
						}
						continue;
					}
					if (c === '"') cap.inString = true;
					else if (c === "{" || c === "[") cap.depth++;
					else if (c === "}" || c === "]") {
						cap.depth--;
						if (cap.depth === 0) {
							end = j + 1;
							break;
						}
					}
				}
				if (end < 0) {
					cap.parts.push(chunk.slice(i));
					i = chunk.length;
					break;
				}
				cap.parts.push(chunk.slice(i, end));
				const text = cap.parts.join("");
				finish(text);
				i = end;
				continue;
			}
			const c = chunk[i] ?? "";
			if (isSpace(c)) {
				i++;
				continue;
			}
			switch (phase) {
				case "start":
					if (c !== "{") fail("it does not start with {");
					phase = "key";
					i++;
					break;
				case "key":
				case "nextKey":
					if (c === "}" && phase === "key") {
						phase = "end";
						i++;
					} else if (c === '"') begin("key", c);
					else fail("a key was expected");
					break;
				case "colon":
					if (c !== ":") fail(": was expected");
					phase = "value";
					i++;
					break;
				case "value":
					if (c === "[") {
						arrays.add(key);
						phase = "item";
						i++;
					} else if (c === "," || c === "}" || c === "]" || c === ":")
						fail("a value was expected");
					else begin("value", c);
					break;
				case "afterValue":
				case "afterItem":
					if (phase === "afterItem" && c === ",") {
						phase = "nextItem";
						i++;
					} else if (phase === "afterItem" && c === "]") {
						phase = "afterValue";
						i++;
					} else if (phase === "afterValue" && c === ",") {
						phase = "nextKey";
						i++;
					} else if (phase === "afterValue" && c === "}") {
						phase = "end";
						i++;
					} else fail(`unexpected ${c}`);
					break;
				case "item":
				case "nextItem":
					if (c === "]" && phase === "item") {
						phase = "afterValue";
						i++;
					} else if (c === "," || c === "]" || c === "}" || c === ":")
						fail("an item was expected");
					else begin("item", c);
					break;
				case "end":
					fail("text after the object");
			}
		}
	}
	// A literal at the very end has no delimiter after it: only possible outside the object.
	if (capture || phase !== "end") fail("it ends too early");
	return { values, arrays };
}
