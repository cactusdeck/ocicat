// What `react/jsx-runtime` reaches in the chunk (an esbuild plugin, see
// e2e/license.mjs): Ocicat's own runtime, handed over in `register`.
import type { WebHost } from "../../../../apps/web/src/extensions/registry";

type Runtime = WebHost["lib"]["jsxRuntime"];
export let jsx: Runtime["jsx"];
export let jsxs: Runtime["jsxs"];
export let Fragment: Runtime["Fragment"];

export function bindJsx(lib: WebHost["lib"]) {
	({ jsx, jsxs, Fragment } = lib.jsxRuntime);
}
