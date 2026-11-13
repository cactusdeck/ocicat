import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	generateSQLiteDrizzleJson,
	generateSQLiteMigration,
} from "drizzle-kit/api";
import { expect, it } from "vitest";
import * as schema from "../db/schema";

// Fails when schema.ts changed without a migration: run `pnpm db:generate`.
it("schema.ts and the latest migration snapshot agree", async () => {
	const meta = join(
		fileURLToPath(import.meta.url),
		"../../../migrations/sqlite/meta",
	);
	const journal = JSON.parse(
		readFileSync(join(meta, "_journal.json"), "utf8"),
	) as { entries: { idx: number }[] };
	const last = journal.entries.at(-1);
	if (!last) throw new Error("The migration journal has no entries");
	const tag = String(last.idx).padStart(4, "0");
	const snapshot = JSON.parse(
		readFileSync(join(meta, `${tag}_snapshot.json`), "utf8"),
	) as { id: string };

	const current = await generateSQLiteDrizzleJson(schema, snapshot.id);
	const statements = await generateSQLiteMigration(
		snapshot as Parameters<typeof generateSQLiteMigration>[0],
		current,
	);
	expect(statements).toEqual([]);
});
