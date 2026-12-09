import { defineConfig } from "vitest/config";
import { engineTestOptions } from "./src/testing/engine.ts";

// Vitest's defaults, plus what OCICAT_TEST_DB=postgres needs (see engineTestOptions).
export default defineConfig({ test: engineTestOptions() });
