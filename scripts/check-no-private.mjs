// Fails when a tracked file references private (Pro / mobile) code.
// Usage: node scripts/check-no-private.mjs [rootDir]
// FORBIDDEN and EXCLUDED are also what `release-check.mjs` looks for in the history.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const FORBIDDEN =
	/pulso-pro|pulso-mobile|@cactusdeck\/grid|sumak|nexora|lightgrid/i;
export const EXCLUDED = new Set([
	"scripts/check-no-private.mjs",
	"scripts/check-no-private.test.mjs",
	"scripts/check-core-portable.mjs",
	"scripts/check-core-portable.test.mjs",
	"pnpm-lock.yaml",
]);

function checkTree(root) {
	const files = execFileSync(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
		{
			cwd: root,
			encoding: "utf8",
		},
	)
		.split("\0")
		.filter((f) => f && !EXCLUDED.has(f));

	const hits = [];
	for (const file of files) {
		const buffer = readFileSync(join(root, file));
		if (buffer.includes(0)) continue; // binary
		buffer
			.toString("utf8")
			.split("\n")
			.forEach((line, i) => {
				if (FORBIDDEN.test(line)) hits.push(`${file}:${i + 1}: ${line.trim()}`);
			});
	}

	if (hits.length > 0) {
		console.error("Forbidden private references found:");
		for (const hit of hits) console.error(`  ${hit}`);
		process.exit(1);
	}
}

if (
	process.argv[1] &&
	realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
	checkTree(process.argv[2] ?? process.cwd());
