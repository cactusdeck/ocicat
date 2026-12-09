// Fails when a tracked file references private (Pro / mobile) code.
// Usage: node scripts/check-no-private.mjs [rootDir]
//        node scripts/check-no-private.mjs --dir <folder>   (every file in it, tracked or not:
//        a build's output, such as apps/demo/dist, which git ignores)
// FORBIDDEN and EXCLUDED are also what `release-check.mjs` looks for in the history.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// The old names (pulso-pro, pulso-mobile) stay: the published history carries them,
// and its scan must keep refusing them.
export const FORBIDDEN =
	/ocicat-pro|ocicat-mobile|@ocicat\/pro\b|pulso-pro|pulso-mobile|@cactusdeck\/grid|sumak|nexora|lightgrid/i;
export const EXCLUDED = new Set([
	"scripts/check-no-private.mjs",
	"scripts/check-no-private.test.mjs",
	"scripts/check-core-portable.mjs",
	"scripts/check-core-portable.test.mjs",
	"pnpm-lock.yaml",
]);

/** `file:line: text` of every forbidden reference; a long (minified) line shows its match only. */
function scan(root, files) {
	const hits = [];
	for (const file of files) {
		const buffer = readFileSync(join(root, file));
		if (buffer.includes(0)) continue; // binary
		buffer
			.toString("utf8")
			.split("\n")
			.forEach((line, i) => {
				const match = FORBIDDEN.exec(line);
				if (!match) return;
				const text =
					line.length > 200
						? `…${line.slice(Math.max(0, match.index - 40), match.index + 60)}…`
						: line.trim();
				hits.push(`${file}:${i + 1}: ${text}`);
			});
	}
	return hits;
}

function report(hits) {
	if (hits.length > 0) {
		console.error("Forbidden private references found:");
		for (const hit of hits) console.error(`  ${hit}`);
		process.exit(1);
	}
}

/** Every file under `dir`, relative to it. */
function walk(dir) {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(dir, join(e.parentPath, e.name)));
}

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
	report(scan(root, files));
}

if (
	process.argv[1] &&
	realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
	if (process.argv[2] === "--dir") {
		const dir = process.argv[3];
		if (!dir) {
			console.error("Usage: check-no-private.mjs --dir <folder>");
			process.exit(2);
		}
		report(scan(dir, walk(dir)));
	} else checkTree(process.argv[2] ?? process.cwd());
