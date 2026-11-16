import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = join(fileURLToPath(import.meta.url), "../..");

/** Cycles that predate this check; nothing may join them and none may be added. */
const KNOWN_CYCLES = ["services/projects.ts -> services/realtime.ts"];

/** Every non-test module of `core/src`, with the modules it imports at run time (not `import type`). */
function runtimeImports(): Map<string, string[]> {
	const graph = new Map<string, string[]>();
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name))
				graph.set(path, []);
		}
	};
	walk(SRC);
	for (const [file, deps] of graph) {
		const source = readFileSync(file, "utf8");
		for (const m of source.matchAll(
			/^(?:import|export)\s+(type\s+)?[^;]*?\bfrom\s+"(\.[^"]+)"/gms,
		)) {
			if (m[1] || !m[2]) continue;
			const target = resolve(dirname(file), m[2]);
			for (const candidate of [`${target}.ts`, join(target, "index.ts")])
				if (graph.has(candidate)) {
					deps.push(candidate);
					break;
				}
		}
	}
	return graph;
}

/** Each cycle as "a -> b -> …", starting at its first module in walk order. */
function cycles(graph: Map<string, string[]>): string[] {
	const found = new Set<string>();
	const state = new Map<string, "open" | "done">();
	const stack: string[] = [];
	const visit = (file: string) => {
		state.set(file, "open");
		stack.push(file);
		for (const dep of graph.get(file) ?? []) {
			if (state.get(dep) === "open")
				found.add(
					stack
						.slice(stack.indexOf(dep))
						.map((f) => relative(SRC, f))
						.join(" -> "),
				);
			else if (!state.has(dep)) visit(dep);
		}
		stack.pop();
		state.set(file, "done");
	};
	for (const file of [...graph.keys()].sort())
		if (!state.has(file)) visit(file);
	return [...found].sort();
}

// A module-level constant read inside a cycle is in its temporal dead zone
// when the other side loads first: services import each other only one way.
it("core modules import each other without new cycles", () => {
	expect(cycles(runtimeImports())).toEqual(KNOWN_CYCLES);
});
