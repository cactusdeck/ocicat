// What `import … from "react"` reaches in the chunk (an esbuild plugin, see
// e2e/license.mjs): Ocicat's own React, handed over in `register`. Nothing may
// use these while the chunk loads, only once `register` ran.
import type { WebHost } from "../../../../apps/web/src/extensions/registry";

type ReactLib = WebHost["lib"]["React"];
export let useEffect: ReactLib["useEffect"];
export let useState: ReactLib["useState"];

export function bindReact(lib: WebHost["lib"]) {
	({ useEffect, useState } = lib.React);
}
