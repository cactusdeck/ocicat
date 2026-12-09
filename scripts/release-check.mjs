// `node scripts/release-check.mjs [--production] [--root <dir>]`: whether the repository can be
// released. One line per broken rule (`rule: detail`) on stderr and exit code 1; secrets and
// private names are located, never printed. Without --production it checks a candidate (-rc.N).
//
//   versions        the seven package.json agree and CHANGELOG.md has `## <version>`
//   trusted_keys    (--production) both key lists have entries whose kid is their key's
//   docs_unreleased no README, guide or deploy file still says it is not released
//   digests         every base image (and syntax frontend) of the Dockerfile and deploy/*.yml
//                   is pinned by digest
//   history_private no private name was ever added (any branch, commit or tag message, path)
//   history_secrets no private key or token was ever added
//   identities      commits per author, committer and tagger of what is released (HEAD, main
//                   and the tags; mail masked in CI); with --production none may be a personal
//                   identity of scripts/release-identities.json (names and mails kept as SHA-256,
//                   so the file names nobody); other branches (the CLA's signatures) are not judged
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { EXCLUDED, FORBIDDEN } from "./check-no-private.mjs";
import { PRODUCT } from "./product.mjs";

const PACKAGES = [
	"package.json",
	"apps/server/package.json",
	"apps/web/package.json",
	"packages/core/package.json",
	"packages/shared/package.json",
	"packages/mcp-bridge/package.json",
	"apps/demo/package.json",
];
const KEYS_FILE = "apps/server/src/license/keys.ts";
/** The personal identities a released history may not carry (`--production`), hashed. */
export const IDENTITIES_FILE = "scripts/release-identities.json";

const UNRELEASED = [
	"not published yet",
	"is not published",
	"nothing is released yet",
	"under construction",
	"todavía no está publicada",
	"no esté publicada",
	"no hay ninguna publicada",
];
const DOCS = /^(README[^/]*$|docs\/|deploy\/)/i;

// A prefix alone is how the code names a kind of secret (`whsec_` is the product's own): only a
// prefix with a body as long as a real one counts.
const TOKENS = [
	["webhook secret", /whsec_[A-Za-z0-9+/=]{24,}/],
	["GitHub token", /gh[pousr]_[A-Za-z0-9]{24,}/],
	["GitHub fine-grained token", /github_pat_[A-Za-z0-9_]{24,}/],
	["npm token", /npm_[A-Za-z0-9]{24,}/],
	["live secret key", /sk_live_[A-Za-z0-9]{24,}/],
	["AWS access key id", /AKIA[0-9A-Z]{16}/],
	["Polar token", /polar_(?:oat|pat)_[A-Za-z0-9]{24,}/],
	["Google client secret", /GOCSPX-[A-Za-z0-9_-]{24,}/],
];
const PEM_HEADER = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;
// What surrounds a key's body when it is written as source: escapes, quotes, joins. Only at
// the ends: taken from the middle too, a line of prose would read as one long base64 word.
// Escapes may be doubled (JSON inside JSON).
const BEFORE_BODY = /^(?:\\+[rn]?|["'`,+\s])+/;
const AFTER_BODY = /(?:\\+[rn]?|["'`,+);}\]\s])+$/;
const BODY = /^[A-Za-z0-9+/=]{32,}/;
// How many lines after a PEM header its body may start (OpenPGP puts headers in between).
const PEM_REACH = 4;

const read = (root, file) => readFileSync(join(root, file), "utf8");
const git = (root, args) =>
	execFileSync("git", args, {
		cwd: root,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});

function versions(root, production, fail) {
	let first;
	for (const file of PACKAGES) {
		let version;
		try {
			version = JSON.parse(read(root, file)).version;
		} catch {
			fail("versions", `${file} cannot be read`);
			continue;
		}
		if (!version) {
			fail("versions", `${file} has no version`);
			continue;
		}
		first ??= version;
		if (version !== first)
			fail("versions", `${file} is ${version}, package.json is ${first}`);
	}
	if (!first) return;
	if (production && !/^\d+\.\d+\.\d+$/.test(first))
		fail("versions", `${first} is not a final version (no -rc.N in a release)`);
	if (!production && !/^\d+\.\d+\.\d+-rc\.\d+$/.test(first))
		fail("versions", `${first} is not a candidate (X.Y.Z-rc.N)`);
	let changelog = "";
	try {
		changelog = read(root, "CHANGELOG.md");
	} catch {}
	const heading = changelog
		.split("\n")
		.some((line) => `${line.trimEnd()} `.startsWith(`## ${first} `));
	if (!heading) fail("versions", `CHANGELOG.md has no "## ${first}"`);
}

async function trustedKeys(root, fail) {
	let keys;
	try {
		keys = await import(pathToFileURL(join(root, KEYS_FILE)));
	} catch (error) {
		fail("trusted_keys", `${KEYS_FILE} cannot be loaded (${error.code})`);
		return;
	}
	for (const family of ["license", "module"]) {
		const list = keys.TRUSTED_KEYS?.[family] ?? [];
		if (list.length === 0) fail("trusted_keys", `${family} has no key`);
		list.forEach((entry, i) => {
			let kid;
			try {
				kid = keys.kidOf(entry.publicKey);
			} catch {
				fail("trusted_keys", `${family}[${i}] is not a public key`);
				return;
			}
			if (kid !== entry.kid)
				fail("trusted_keys", `${family}[${i}]: the kid is not its key's`);
		});
	}
}

function docsUnreleased(root, fail) {
	const files = git(root, [
		"ls-files",
		"-z",
		"--cached",
		"--others",
		"--exclude-standard",
	])
		.split("\0")
		.filter((file) => DOCS.test(file));
	for (const file of files) {
		let text;
		try {
			text = read(root, file);
		} catch {
			continue; // deleted and not yet staged
		}
		text
			.normalize("NFC")
			.split("\n")
			.forEach((line, i) => {
				const low = line.toLowerCase();
				const phrase = UNRELEASED.find((p) => low.includes(p));
				if (phrase)
					fail("docs_unreleased", `${file}:${i + 1} says "${phrase}"`);
			});
	}
}

/** `${NAME:-default}` becomes its default; any other variable stays as written. */
const withDefaults = (text, values = {}) =>
	text.replace(
		/\$\{(\w+)(?::?-([^}]*))?\}|\$(\w+)/g,
		(all, name, fallback, bare) => values[name ?? bare] ?? fallback ?? all,
	);

const pinned = (ref) =>
	/@sha256:[0-9a-f]{64}$/.test(ref) ||
	ref.replace(/@.*$/, "").replace(/:[^/:]*$/, "") === PRODUCT.image;

function dockerfileImages(text) {
	const args = {};
	const stages = new Set(["scratch"]);
	const images = [];
	text.split("\n").forEach((line, i) => {
		// The frontend that reads the Dockerfile is an image too.
		const syntax = line.match(/^#\s*syntax\s*=\s*(\S+)/i);
		if (syntax) images.push([i + 1, syntax[1]]);
		const arg = line.match(/^\s*ARG\s+(\w+)=(\S+)/i);
		if (arg) args[arg[1]] = arg[2];
		const from = line.match(/^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i);
		if (!from) return;
		const ref = withDefaults(from[1], args);
		if (!stages.has(ref.toLowerCase())) images.push([i + 1, ref]);
		if (from[2]) stages.add(from[2].toLowerCase());
	});
	return images;
}

const composeImages = (text) =>
	text.split("\n").flatMap((line, i) => {
		const found = line.match(/^\s*image:\s*["']?([^"'#]+?)["']?\s*(?:#.*)?$/);
		return found ? [[i + 1, withDefaults(found[1])]] : [];
	});

function digests(root, fail) {
	let deploy = [];
	try {
		deploy = readdirSync(join(root, "deploy"))
			.filter((name) => /\.ya?ml$/.test(name))
			.map((name) => `deploy/${name}`);
	} catch {}
	for (const [file, images] of [
		["Dockerfile", dockerfileImages],
		...deploy.map((name) => [name, composeImages]),
	]) {
		let text;
		try {
			text = read(root, file);
		} catch {
			fail("digests", `${file} cannot be read`);
			continue;
		}
		for (const [line, ref] of images(text))
			if (!pinned(ref))
				fail("digests", `${file}:${line} ${ref} has no @sha256 digest`);
	}
}

/** The file of a `diff --git a/<path> b/<path>` line (no renames: both sides are one). */
const pathOfDiff = (line) => {
	const sides = line.slice("diff --git ".length);
	if (sides.endsWith('"')) return sides.slice(sides.lastIndexOf('"b/') + 3, -1);
	return sides.slice(2, (sides.length - 1) / 2);
};

/**
 * Walks `git log -p --all` and calls `onLine(line, where)` for every commit message line and
 * every added line (`where` = { commit, path }), and once for the path of every changed file,
 * binary ones too.
 */
function walkHistory(root, onLine) {
	const child = spawn(
		"git",
		[
			"-c",
			"core.quotePath=false",
			"log",
			"--all",
			"-p",
			// Whatever the user's git settings say: the first commit and every parent of a merge.
			"--root",
			"--diff-merges=separate",
			"--no-renames",
			"--no-color",
			"--no-ext-diff",
			"--no-textconv",
			"--src-prefix=a/",
			"--dst-prefix=b/",
			"--format=%x01%H%n%B%n%x02",
		],
		{ cwd: root, stdio: ["ignore", "pipe", "inherit"] },
	);
	let commit = "";
	let path = null;
	let state = "message";
	const take = (line) => {
		if (line.startsWith("\x01")) {
			commit = line.slice(1, 13);
			path = null;
			state = "message";
		} else if (state === "message") {
			if (line === "\x02") state = "diff";
			else onLine(line, { commit, path: null });
		} else if (line.startsWith("diff --git ")) {
			path = pathOfDiff(line);
			state = "header";
			onLine(path, { commit, path, isName: true });
		} else if (line.startsWith("@@")) state = "hunk";
		else if (state === "hunk" && line.startsWith("+"))
			onLine(line.slice(1), { commit, path });
	};
	// Split on "\n" only: node:readline also breaks on characters that git does not.
	let rest = "";
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk) => {
		const lines = (rest + chunk).split("\n");
		rest = lines.pop();
		for (const line of lines) take(line);
	});
	return new Promise((done, reject) => {
		child.once("error", reject);
		child.once("close", (code) => {
			if (rest) take(rest);
			if (code === 0) done();
			else reject(new Error(`git log exited with ${code}`));
		});
	});
}

/** The name of every tag and the message of the annotated ones: pushed with the history. */
function walkTags(root, onLine) {
	const tags = git(root, [
		"for-each-ref",
		"--format=%(objecttype)%00%(refname:short)%00%(contents)%01",
		"refs/tags",
	]);
	for (const entry of tags.split("\x01\n").filter(Boolean)) {
		const [type, tag, message] = entry.split("\0");
		const lines = type === "tag" ? message.split("\n") : [];
		for (const line of [tag, ...lines])
			onLine(line, { tag, commit: `tag ${tag}`, path: null });
	}
}

async function history(root, fail) {
	if (git(root, ["rev-parse", "--is-shallow-repository"]).trim() === "true") {
		for (const rule of ["history_private", "history_secrets"])
			fail(rule, "the clone is shallow: the whole history is needed");
		return;
	}
	const everywhere = new RegExp(FORBIDDEN.source, "gi");
	const masked = (text) => text.replace(everywhere, "***");
	const shown = ({ tag, commit, path }) => {
		if (tag) return `tag ${masked(tag)}`;
		return `${path ? masked(path) : "commit message"} (commit ${commit})`;
	};
	let pem = null;
	const look = (line, where) => {
		if (!EXCLUDED.has(where.path) && FORBIDDEN.test(line))
			fail("history_private", `a private name in ${shown(where)}`);
		for (const [kind, pattern] of TOKENS)
			if (pattern.test(line))
				fail("history_secrets", `${kind} in ${shown(where)}`);
		const at = `${where.commit}\n${where.path}`;
		if (where.isName) return;
		const header = PEM_HEADER.exec(line);
		let body = null;
		if (header) {
			pem = { at, left: PEM_REACH };
			const same = line.slice(header.index + header[0].length);
			body = BODY.test(same.replace(BEFORE_BODY, ""));
		} else if (pem?.at === at && pem.left > 0) {
			pem.left -= 1;
			const bare = line.replace(BEFORE_BODY, "").replace(AFTER_BODY, "");
			body = BODY.exec(bare)?.[0] === bare;
		}
		if (body) {
			fail("history_secrets", `private key block in ${shown(where)}`);
			pem = null;
		}
	};
	await walkHistory(root, look);
	walkTags(root, look);
}

/** What is hashed of a name or a mail: lowercase, without accents, trimmed. */
export const identityHash = (value) =>
	createHash("sha256")
		.update(value.normalize("NFKD").replace(/\p{M}/gu, "").trim().toLowerCase())
		.digest("hex");

/** The SHA-256 of the denied names and mails of `IDENTITIES_FILE`, or null when it cannot be read. */
function deniedIdentities(root) {
	try {
		const { denied } = JSON.parse(read(root, IDENTITIES_FILE));
		if (
			Array.isArray(denied) &&
			denied.length > 0 &&
			denied.every(
				(hash) => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash),
			)
		)
			return new Set(denied);
	} catch {}
	return null;
}

/** What is released: HEAD, main (local or fetched) and every tag. */
function releaseRefs(root) {
	const refs = ["HEAD"];
	for (const ref of ["refs/heads/main", "refs/remotes/origin/main"])
		try {
			git(root, ["rev-parse", "--verify", "--quiet", ref]);
			refs.push(ref);
		} catch {}
	return [...refs, "--tags"];
}

function identities(root, production, say, fail) {
	const counts = new Map();
	const of = (who) => {
		if (!counts.has(who))
			counts.set(who, { authored: 0, committed: 0, tagged: 0 });
		return counts.get(who);
	};
	const log = git(root, [
		"log",
		...releaseRefs(root),
		"--format=%an <%ae>%x09%cn <%ce>",
	]);
	for (const line of log.split("\n").filter(Boolean)) {
		const [author, committer] = line.split("\t");
		of(author).authored += 1;
		of(committer).committed += 1;
	}
	// An annotated tag carries its tagger, published with it.
	const taggers = git(root, [
		"for-each-ref",
		"--format=%(objecttype)%09%(taggername) %(taggeremail)",
		"refs/tags",
	]);
	for (const line of taggers.split("\n").filter(Boolean)) {
		const [type, tagger] = line.split("\t");
		if (type === "tag") of(tagger).tagged += 1;
	}
	const shown = (who) =>
		process.env.CI ? who.replace(/<[^>]*>/, "<***>") : who;
	const told = ({ authored, committed, tagged }) =>
		`${authored} authored, ${committed} committed${tagged ? `, ${tagged} tagged` : ""}`;
	for (const [who, count] of counts)
		say(`identities: ${shown(who)}: ${told(count)}`);
	if (!production) return;
	const denied = deniedIdentities(root);
	if (!denied) {
		fail(
			"identities",
			`${IDENTITIES_FILE} cannot be read (an object with "denied": [<SHA-256 of a name or a mail>, …])`,
		);
		return;
	}
	for (const [who, count] of counts) {
		const [, name = "", mail = ""] = /^(.*) <(.*)>$/.exec(who) ?? [];
		if (denied.has(identityHash(name)) || denied.has(identityHash(mail)))
			// Never named: it is the identity the file keeps hashed.
			fail(
				"identities",
				`a personal identity of ${IDENTITIES_FILE} is on what is released (${told(count)}): rewrite the history first`,
			);
	}
}

export async function releaseCheck({ root, production, say = () => {} }) {
	const broken = new Set();
	const fail = (rule, detail) => broken.add(`${rule}: ${detail}`);
	versions(root, production, fail);
	if (production) await trustedKeys(root, fail);
	docsUnreleased(root, fail);
	digests(root, fail);
	await history(root, fail);
	identities(root, production, say, fail);
	return [...broken];
}

if (
	process.argv[1] &&
	// The real path: through a link the two would differ and no rule would run.
	realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	// pnpm hands `--` through to the script.
	const args = process.argv.slice(2).filter((arg) => arg !== "--");
	const { values } = parseArgs({
		args,
		options: {
			production: { type: "boolean", default: false },
			root: { type: "string" },
		},
	});
	const broken = await releaseCheck({
		root: resolve(values.root ?? fileURLToPath(new URL("..", import.meta.url))),
		production: values.production,
		say: (line) => console.log(line),
	});
	for (const line of broken) console.error(line);
	if (broken.length > 0) process.exitCode = 1;
}
