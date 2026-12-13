import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [react()],
	server: {
		proxy: {
			"/api": { target: "http://localhost:3000", ws: true },
			"/.well-known": "http://localhost:3000",
			"/theme.css": "http://localhost:3000",
			"/brand": "http://localhost:3000",
			"/ext/": "http://localhost:3000",
			"/mcp": "http://localhost:3000",
		},
	},
	build: {
		target: "es2022",
		outDir: "dist",
	},
	test: {
		// Two-core CI runners: 20 s per test there, Vitest's 5 s locally.
		...(process.env.CI ? { testTimeout: 20_000, hookTimeout: 30_000 } : {}),
		environment: "jsdom",
		setupFiles: ["./src/test/setup.ts"],
		css: false,
	},
});
