import "./maxListeners";
import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";
import { defaultRealtime } from "../testing/realtimeHandlers";
import { server } from "../testing/server";
import { installIntersectionObserverStub } from "./intersection";

// Screens load lazily and Radix animates; a busy machine needs more than the 1 s default.
configure({ asyncUtilTimeout: 4000 });

// Any request a test did not mock is a bug in the test.
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());

afterEach(() => {
	cleanup();
	server.resetHandlers();
	defaultRealtime.mute(false);
	try {
		localStorage.clear();
	} catch {
		// storage can be unavailable
	}
});

// jsdom lacks these; Radix Select and Dialog rely on them.
if (!("ResizeObserver" in globalThis)) {
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}
installIntersectionObserverStub();
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
if (!window.matchMedia) {
	window.matchMedia = (query: string) =>
		({
			matches: false,
			media: query,
			addEventListener() {},
			removeEventListener() {},
			addListener() {},
			removeListener() {},
			onchange: null,
			dispatchEvent: () => false,
		}) as MediaQueryList;
}
