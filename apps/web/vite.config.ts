import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [react()],
	server: {
		proxy: { "/api": "http://localhost:3000" },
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
