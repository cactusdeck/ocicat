import { defineConfig } from "drizzle-kit";

// PostgreSQL migrations, generated from the mirror schema. Tags line up with
// migrations/sqlite through scripts/embed-migrations.mjs; run both with
// `pnpm db:generate --name <tag>`.
export default defineConfig({
	dialect: "postgresql",
	schema: "./src/db/schema.pg.ts",
	out: "./migrations/postgres",
});
