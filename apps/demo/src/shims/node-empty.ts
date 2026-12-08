// What the demo's build puts in place of a Node module the browser does not
// have (`vite.config.ts` generates one module per `node:*` import, with every
// name the real module exports). Importing it is harmless; calling any of its
// functions, or constructing any of its classes, throws: the server code that
// needs them (disk, network, processes) has no place in the demo.

/** A function (and constructor) that throws, named after what it stands in for. */
export function unavailable(module: string, name: string): never {
	const what = `${module}.${name}`;
	const stub = function unavailableInTheDemo(): never {
		throw new Error(`${what} is not available in the demo`);
	};
	Object.defineProperty(stub, "name", { value: name });
	return stub as never;
}
