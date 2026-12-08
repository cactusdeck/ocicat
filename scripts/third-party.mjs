// `node scripts/third-party.mjs --web <web dist> --server <server node_modules>`: writes the
// notices of every third-party package that ships: `<web dist>/THIRD-PARTY.txt` for what is
// bundled into the web app, and `THIRD-PARTY.txt` (in the current folder) for the server.
// What ships is walked from the package.json beside each folder: dependencies, optional ones
// that are installed and required peers, through the workspace's own packages. It fails, and
// writes nothing, on a license outside the list or a package with no license text.
import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PRODUCT } from "./product.mjs";
import { PINNED } from "./third-party-pinned.mjs";

const ALLOWED = new Set([
	"MIT",
	"MIT-0",
	"ISC",
	"BSD-2-Clause",
	"BSD-3-Clause",
	"Apache-2.0",
	"0BSD",
	"BlueOak-1.0.0",
	"CC0-1.0",
	"MPL-2.0",
	"OFL-1.1",
	"Unlicense",
]);
const LICENSE_FILE =
	/^(licen[cs]e|copying|unlicense|ofl)(-[\w.-]+|\.(md|txt|markdown|mit|apache|mpl|bsd))?$/i;
const NOTICE_FILE = /^notice(\.(md|txt))?$/i;
const RULE = "-".repeat(80);

/**
 * Whether an SPDX expression can be complied with using only the list: one side of an `OR`,
 * both sides of an `AND`, `AND` binding tighter. Anything it cannot read (`WITH`, an open
 * parenthesis) is not allowed.
 */
function allowed(expression) {
	const tokens = expression.match(/[()]|[^\s()]+/g) ?? [];
	let next = 0;
	let broken = false;
	const atom = () => {
		const token = tokens[next++];
		if (token !== "(") return ALLOWED.has(token);
		const inside = either();
		if (tokens[next++] !== ")") broken = true;
		return inside;
	};
	const both = () => {
		let ok = atom();
		while (tokens[next] === "AND") {
			next += 1;
			ok = atom() && ok;
		}
		return ok;
	};
	const either = () => {
		let ok = both();
		while (tokens[next] === "OR") {
			next += 1;
			ok = both() || ok;
		}
		return ok;
	};
	const ok = either();
	return ok && !broken && next === tokens.length;
}

const manifestOf = (dir) =>
	JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));

/** Node's own lookup, from a package's real folder up; null when it is not installed. */
function find(from, name) {
	for (let dir = from; ; dir = dirname(dir)) {
		const candidate = join(dir, "node_modules", name);
		if (existsSync(join(candidate, "package.json")))
			return realpathSync(candidate);
		if (dirname(dir) === dir) return null;
	}
}

/** Every package that ships with the one in `dir`, without the workspace's own. */
function walk(dir, problems) {
	const packages = new Map();
	const seen = new Set();
	const visit = (from) => {
		if (seen.has(from)) return;
		seen.add(from);
		const manifest = manifestOf(from);
		const optional = manifest.optionalDependencies ?? {};
		const peers = Object.keys(manifest.peerDependencies ?? {}).filter(
			(name) => !manifest.peerDependenciesMeta?.[name]?.optional,
		);
		const names = new Set([
			...Object.keys(manifest.dependencies ?? {}),
			...Object.keys(optional),
			...peers,
		]);
		for (const name of names) {
			const to = find(from, name);
			if (!to) {
				if (!(name in optional) && !peers.includes(name))
					problems.push(`${name}: not installed (needed by ${manifest.name})`);
				continue;
			}
			if (to.split(sep).includes("node_modules")) {
				const found = manifestOf(to);
				packages.set(`${found.name}@${found.version}`, {
					dir: to,
					manifest: found,
				});
			}
			visit(to);
		}
	};
	visit(realpathSync(dir));
	return [...packages.values()].sort(
		(a, b) =>
			a.manifest.name.localeCompare(b.manifest.name, "en") ||
			a.manifest.version.localeCompare(b.manifest.version, "en"),
	);
}

const licenseOf = ({ license, licenses }) => {
	if (typeof license === "string") return license;
	if (license?.type) return license.type;
	return licenses?.map((l) => l.type).join(" OR ");
};

const textOf = (file) =>
	readFileSync(file, "utf8").replace(/\r\n?/g, "\n").trim();

function noticeOf({ dir, manifest }, problems) {
	const { name, version } = manifest;
	const who = `${name}@${version}`;
	const license = licenseOf(manifest);
	if (!license) {
		problems.push(`${who}: no license in its package.json`);
		return null;
	}
	if (!allowed(license)) {
		problems.push(`${who}: license ${license} is not on the list`);
		return null;
	}
	const files = readdirSync(dir, { withFileTypes: true })
		.filter((entry) => !entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
	const own = files.filter((file) => LICENSE_FILE.test(file));
	const texts = own.map((file) => textOf(join(dir, file)));
	if (texts.length === 0) {
		const pin = PINNED[name];
		if (!pin || pin.version !== version || pin.license !== license) {
			const why = pin ? ` (pinned for ${pin.version}, ${pin.license})` : "";
			problems.push(`${who}: no license text${why}`);
			return null;
		}
		texts.push(`${pin.copyright}\n\n${pin.text}`);
	}
	for (const file of files.filter((f) => NOTICE_FILE.test(f)))
		texts.push(textOf(join(dir, file)));
	return `${RULE}\n${name} ${version} (${license})\n${RULE}\n\n${texts.join("\n\n")}\n`;
}

function document(packages, part, problems) {
	const notices = packages.map((p) => noticeOf(p, problems));
	return `Third-party software in ${PRODUCT.name} (${part}).\n\n${notices.join("\n")}`;
}

function main(argv) {
	const { values } = parseArgs({
		// pnpm hands `--` through to the script.
		args: argv.filter((arg) => arg !== "--"),
		options: { web: { type: "string" }, server: { type: "string" } },
	});
	if (!values.web || !values.server)
		throw new Error(
			"Usage: third-party.mjs --web <web dist> --server <server node_modules>",
		);
	const problems = [];
	const outputs = [
		[
			join(resolve(values.web), "THIRD-PARTY.txt"),
			"web app",
			dirname(resolve(values.web)),
		],
		[resolve("THIRD-PARTY.txt"), "server", dirname(resolve(values.server))],
	].map(([file, part, from]) => [
		file,
		document(walk(from, problems), part, problems),
	]);
	if (problems.length > 0) {
		console.error("third-party: these packages cannot be listed:");
		for (const problem of new Set(problems)) console.error(`  ${problem}`);
		process.exitCode = 1;
		return;
	}
	for (const [file, text] of outputs) writeFileSync(file, text);
}

if (
	process.argv[1] &&
	realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
	main(process.argv.slice(2));
