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
		environment: "jsdom",
		setupFiles: ["./src/test/setup.ts"],
		css: false,
	},
});
