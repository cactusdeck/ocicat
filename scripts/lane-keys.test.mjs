import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The lane keys are Drizzle expressions: no table or column name written as text.
test("taskLaneKeys.ts holds no literal table or column names", () => {
	const src = readFileSync(
		fileURLToPath(
			new URL("../packages/core/src/services/taskLaneKeys.ts", import.meta.url),
		),
		"utf8",
	);
	assert.doesNotMatch(src, /\b(select|from)\s+\w+\s+(as|where)\b/i);
	assert.doesNotMatch(src, /\b[a-z]+_[a-z]+_?id\b/);
});
