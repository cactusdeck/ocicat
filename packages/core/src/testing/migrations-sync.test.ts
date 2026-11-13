import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { migrations } from "../db/migrations.generated";

// Fails when migrations/sqlite and migrations.generated.ts drift apart:
// run `pnpm db:generate` (or `node scripts/embed-migrations.mjs`) to fix.
it("migrations.generated.ts matches the SQL files and the journal", () => {
	const dir = join(
		fileURLToPath(import.meta.url),
		"../../../migrations/sqlite",
	);
	const journal = JSON.parse(
		readFileSync(join(dir, "meta", "_journal.json"), "utf8"),
	) as { entries: { tag: string }[] };
	expect(migrations).toEqual(
		journal.entries.map((e) => ({
			tag: e.tag,
			sql: readFileSync(join(dir, `${e.tag}.sql`), "utf8"),
		})),
	);
});
