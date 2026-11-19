// `pnpm db:generate --name <tag>`: one migration per dialect with the same
// name (drizzle-kit from schema.ts and from schema.pg.ts), then both embedded
// by embed-migrations.mjs, which fails if the two folders do not line up.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const at = args.indexOf("--name");
const name = at === -1 ? undefined : args[at + 1];
if (!name || !/^[a-z0-9_]+$/.test(name)) {
	console.error("Usage: pnpm db:generate --name <tag> (lowercase, digits, _)");
	process.exit(2);
}

const run = (script) =>
	execFileSync("pnpm", ["run", "--silent", script, "--name", name], {
		cwd: root,
		stdio: "inherit",
	});
run("db:generate:sqlite");
run("db:generate:pg");
execFileSync(
	process.execPath,
	[join(root, "scripts", "embed-migrations.mjs")],
	{
		stdio: "inherit",
	},
);
