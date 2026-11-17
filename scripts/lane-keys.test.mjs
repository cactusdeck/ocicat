import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The lane keys are Drizzle expressions: no table or column name written as text.
const LITERALS = [
	"epic_id",
	"parent_id",
	"task_id",
	"user_id",
	"status_id",
	"project_id",
	"deleted_at",
	"created_at",
	"primary_assignee_id",
	"task_assignees",
];
// The Drizzle objects `tasks` and `statuses` are code; only the quoted names are text.
const names = new RegExp(
	`\\b(?:${LITERALS.join("|")})\\b|["'\`](?:tasks|statuses)["'\`]`,
);
const rawSelect = /\b(select|from)\s+\w+\s+(as|where)\b/i;

/** Source without comments, so the doc text may name tables. */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
const offences = (src) => {
	const text = code(src);
	return [names.exec(text)?.[0], rawSelect.exec(text)?.[0]].filter(Boolean);
};

test("the check catches literal names and raw selects", () => {
	assert.deepEqual(offences("sql`epic_id`"), ["epic_id"]);
	assert.deepEqual(offences('sql`"tasks".x`'), ['"tasks"']);
	assert.deepEqual(offences("sql`select x from tasks as t`").length > 0, true);
	assert.deepEqual(offences("// the tasks table\nconst a = 1;"), []);
});

test("taskLaneKeys.ts holds no literal table or column names", () => {
	const src = readFileSync(
		fileURLToPath(
			new URL("../packages/core/src/services/taskLaneKeys.ts", import.meta.url),
		),
		"utf8",
	);
	assert.deepEqual(offences(src), []);
});
