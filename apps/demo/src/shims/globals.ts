// Globals the server's code expects from Node, set before any of it is
// evaluated (the worker imports this module first).
import { Buffer } from "./node-buffer";

const scope = globalThis as { Buffer?: unknown };
scope.Buffer ??= Buffer;
