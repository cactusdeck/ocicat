#!/usr/bin/env node
/**
 * The public demo's Netlify package. For whoever maintains the demo.
 *
 *   pnpm demo:build
 *   node apps/demo/scripts/demo-deploy.mjs           dry run: lists what would go and sends nothing
 *   node apps/demo/scripts/demo-deploy.mjs --deploy  zips apps/demo/dist and posts it to the site
 *
 * `--deploy` is the owner's step, never an agent's. It needs the site's id in
 * <SLUG>_DEMO_NETLIFY_SITE_ID and the token of the owner's Netlify CLI, which
 * is read only after the id is there.
 *
 * A new site: no linked repository, builds off (stop_builds), `sso_login:false`
 * and `built_with_badge_enabled:false`; the domain is a CNAME to
 * `<site name>.netlify.app` with the proxy off (DNS only).
 */
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PRODUCT } from "../../../scripts/product.mjs";

export const SITE_ID_ENV = `${PRODUCT.slug.toUpperCase()}_DEMO_NETLIFY_SITE_ID`;

/** What the host must receive, or the demo would be served without its rules. */
const REQUIRED = [
	"index.html",
	"sw.js",
	"_headers",
	"_redirects",
	"robots.txt",
	"seed/seed.json",
];

const here = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(here, "../dist");

export function listFiles(dir, base = dir) {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		return entry.isDirectory()
			? listFiles(path, base)
			: [{ path: relative(base, path), size: statSync(path).size }];
	});
}

/** The token of the Netlify CLI's own login. */
function cliToken() {
	const config = JSON.parse(
		readFileSync(
			join(homedir(), "Library/Preferences/netlify/config.json"),
			"utf8",
		),
	);
	const token = Object.values(config.users ?? {})[0]?.auth?.token;
	if (!token)
		throw new Error("No Netlify token: log in with the Netlify CLI first.");
	return token;
}

function zipOf(dir) {
	const work = mkdtempSync(join(tmpdir(), `${PRODUCT.slug}-demo-deploy-`));
	try {
		const zip = join(work, "demo.zip");
		execFileSync("zip", ["-qr", zip, "."], { cwd: dir });
		return readFileSync(zip);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

/** The command. `fetchFn`, `readToken` and `log` are replaced by the tests. */
export async function main(args, options = {}) {
	const {
		dist = DIST,
		env = process.env,
		log = console.log,
		fetchFn = fetch,
		readToken = cliToken,
	} = options;
	const unknown = args.filter((a) => a !== "--deploy");
	if (unknown.length > 0)
		throw new Error(`Unknown argument "${unknown[0]}". Only --deploy.`);
	const deploying = args.includes("--deploy");
	const siteId = env[SITE_ID_ENV];
	if (deploying && !siteId)
		throw new Error(
			`--deploy needs ${SITE_ID_ENV}: create the ${PRODUCT.demoSite} site first.`,
		);
	if (!existsSync(dist))
		throw new Error(`${dist} is missing: run "pnpm demo:build" first.`);
	const files = listFiles(dist).sort((a, b) => a.path.localeCompare(b.path));
	const missing = REQUIRED.filter((r) => !files.some((f) => f.path === r));
	if (missing.length > 0)
		throw new Error(`Not a complete demo, missing: ${missing.join(", ")}`);

	for (const file of files)
		log(`${String(file.size).padStart(9)}  ${file.path}`);
	const bytes = files.reduce((sum, f) => sum + f.size, 0);
	log(`${files.length} files, ${(bytes / 1024 / 1024).toFixed(2)} MB`);
	log(`Netlify site: ${PRODUCT.demoSite}, https://${PRODUCT.demoHost}`);
	if (!deploying) {
		log("Dry run: nothing was sent.");
		return;
	}
	const res = await fetchFn(
		`https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}/deploys`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${readToken()}`,
				"Content-Type": "application/zip",
			},
			body: zipOf(dist),
		},
	);
	// The status only: an error body of the API may repeat what was sent.
	if (!res.ok) throw new Error(`The deploy failed: ${res.status}`);
	const result = await res.json();
	log(`Deployed ${result.id} (${result.state})`);
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	try {
		await main(process.argv.slice(2));
	} catch (error) {
		console.error(error.message);
		process.exit(1);
	}
}
