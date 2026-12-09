// `node scripts/release-meta.mjs <tag> --notes <file>`: for the release workflow. It refuses a
// tag that is not the version, and any candidate (they are never published), writes that
// version's section of CHANGELOG.md to <file> and adds `version`, `title` and the image `tags`
// to $GITHUB_OUTPUT. `latest` goes only to the highest version tagged (a 1.0.x published after
// 1.1 does not move it back).
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PRODUCT } from "./product.mjs";

/** `a` compared with `b`, both X.Y.Z: negative, zero or positive. */
const compare = (a, b) => {
	const [x, y] = [a, b].map((v) => v.split(".").map(Number));
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
	return 0;
};

/**
 * The release of `tag`: `released` are the versions of the repository's other final tags
 * (`vX.Y.Z`); `latest` is added only when none of them is higher.
 */
export function releaseMeta(tag, version, changelog, released = []) {
	if (tag !== `v${version}`)
		throw new Error(`The tag ${tag} is not v${version}, the version.`);
	if (!/^\d+\.\d+\.\d+$/.test(version))
		throw new Error(`${version} is a candidate: it is never published.`);
	const lines = changelog.split("\n");
	const start = lines.findIndex((line) =>
		`${line.trimEnd()} `.startsWith(`## ${version} `),
	);
	if (start === -1) throw new Error(`CHANGELOG.md has no "## ${version}".`);
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((line) => line.startsWith("## "));
	const notes = rest
		.slice(0, end === -1 ? undefined : end)
		.join("\n")
		.trim();
	const line = version.split(".").slice(0, 2).join(".");
	return {
		version,
		title: `${PRODUCT.name} ${version}`,
		tags: [
			version,
			line,
			...(released.some((other) => compare(other, version) > 0)
				? []
				: ["latest"]),
		].map((t) => `${PRODUCT.image}:${t}`),
		notes: `${notes}\n`,
	};
}

if (
	process.argv[1] &&
	realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const { values, positionals } = parseArgs({
		options: { notes: { type: "string" } },
		allowPositionals: true,
	});
	const read = (file) =>
		readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
	const released = execFileSync("git", ["tag", "--list", "v*.*.*"], {
		cwd: fileURLToPath(new URL("..", import.meta.url)),
		encoding: "utf8",
	})
		.split("\n")
		.map((t) => /^v(\d+\.\d+\.\d+)$/.exec(t.trim())?.[1])
		.filter(Boolean);
	const meta = releaseMeta(
		positionals[0],
		JSON.parse(read("package.json")).version,
		read("CHANGELOG.md"),
		released,
	);
	if (values.notes) writeFileSync(values.notes, meta.notes);
	const output = [
		`version=${meta.version}`,
		`title=${meta.title}`,
		`tags<<END\n${meta.tags.join("\n")}\nEND`,
		"",
	].join("\n");
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, output);
	else process.stdout.write(output);
}
