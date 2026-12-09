import { defineConfig } from "vitest/config";
import { engineTestOptions } from "../../packages/core/src/testing/engine.ts";

// Vitest's defaults, plus what OCICAT_TEST_DB=postgres needs (see engineTestOptions).
export default defineConfig({ test: engineTestOptions() });
