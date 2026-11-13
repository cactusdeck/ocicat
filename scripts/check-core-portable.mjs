// Fails when packages/core or packages/shared use Node-only APIs.
// Usage: node scripts/check-core-portable.mjs [rootDir]
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, relative, sep } from "node:path";

const root = process.argv[2] ?? process.cwd();
const bare = [
	...new Set(
		builtinModules
			.filter((m) => !m.startsWith("_"))
			.map((m) => m.split("/")[0]),
	),
];
const names = bare.join("|");

const RULES = [
	[
		/\bfrom\s*["']node:|\bimport\s*\(\s*["']node:|\brequire\s*\(\s*["']node:|\bimport\s*["']node:/,
		"import of node:*",
	],
	[
		new RegExp(
			`\\bfrom\\s*["'](?:${names})(?:/[^"']*)?["']|\\bimport\\s*\\(\\s*["'](?:${names})(?:/[^"']*)?["']|\\brequire\\s*\\(\\s*["'](?:${names})(?:/[^"']*)?["']`,
		),
		"import of a Node builtin",
	],
	[/\bprocess\./, "use of process"],
	[/\bBuffer\b/, "use of Buffer"],
];

function* walk(dir) {
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const e of entries) {
		const p = join(dir, e.name);
		if (e.isDirectory()) yield* walk(p);
		else if (e.name.endsWith(".ts")) yield p;
	}
}

const hits = [];
for (const pkg of ["core", "shared"]) {
	for (const file of walk(join(root, "packages", pkg, "src"))) {
		const rel = relative(root, file).split(sep).join("/");
		if (rel.startsWith("packages/core/src/testing/")) continue;
		readFileSync(file, "utf8")
			.split("\n")
			.forEach((line, i) => {
				for (const [re, why] of RULES) {
					if (re.test(line)) hits.push(`${rel}:${i + 1}: ${why}`);
				}
			});
	}
}

if (hits.length > 0) {
	console.error("Non-portable code in core/shared:");
	for (const hit of hits) console.error(`  ${hit}`);
	process.exit(1);
}
