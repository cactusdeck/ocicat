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

// The first test of a file would pay for loading the lazy chunks the app imports on demand (task
// detail with its Markdown, the palette, the project and inbox pages) and could outlast the wait of
// its own assertions on a busy machine: load them once, before any test, where the time is not measured.
beforeAll(async () => {
	await Promise.all([
		import("../features/tasks/TaskDetail"),
		import("../features/tasks/ProjectTasksPage"),
		import("../features/projects/ProjectLayout"),
		import("../features/inbox/InboxPage"),
		import("../features/palette/CommandPalette"),
		import("../features/palette/ShortcutsDialog"),
		import("../features/palette/NewTaskFlow"),
		import("../features/projects/ProjectViewsNav"),
	]);
}, 30_000);
afterAll(() => server.close());

afterEach(async () => {
	cleanup();
	// Imported late on purpose: a test file that mocks the provider must be the first to load it.
	const { resetPresenceForTests } = await import("../realtime/usePresence");
	resetPresenceForTests();
	// The extension a page loaded is module state too: each test is a new page.
	const { resetExtensionsForTests } = await import("../extensions/registry");
	resetExtensionsForTests();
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
// ProseMirror (the description editor) measures ranges to scroll the selection into view.
const noRects = () => {
	const rects: DOMRect[] = [];
	return Object.assign(rects, { item: () => null }) as unknown as DOMRectList;
};
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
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
// jsdom has no object URLs; a task being created shows its pasted images from one.
let objectUrls = 0;
URL.createObjectURL ??= () => `blob:http://localhost/test-${++objectUrls}`;
URL.revokeObjectURL ??= () => {};
