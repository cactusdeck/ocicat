/** jsdom has no IntersectionObserver: a stub that records what is observed and lets a test fire it. */
type Callback = IntersectionObserverCallback;

const live = new Set<StubIntersectionObserver>();

class StubIntersectionObserver implements IntersectionObserver {
	readonly root: Element | Document | null;
	readonly rootMargin: string;
	readonly scrollMargin = "0px";
	readonly thresholds = [0];
	readonly targets = new Set<Element>();
	constructor(
		private readonly callback: Callback,
		options?: IntersectionObserverInit,
	) {
		this.root = options?.root ?? null;
		this.rootMargin = options?.rootMargin ?? "0px";
		live.add(this);
	}
	observe(target: Element) {
		this.targets.add(target);
	}
	unobserve(target: Element) {
		this.targets.delete(target);
	}
	disconnect() {
		this.targets.clear();
		live.delete(this);
	}
	takeRecords(): IntersectionObserverEntry[] {
		return [];
	}
	fire(target: Element, isIntersecting: boolean) {
		this.callback(
			[
				{
					target,
					isIntersecting,
					intersectionRatio: isIntersecting ? 1 : 0,
					time: 0,
					boundingClientRect: target.getBoundingClientRect(),
					intersectionRect: target.getBoundingClientRect(),
					rootBounds: null,
				},
			],
			this,
		);
	}
}

export function installIntersectionObserverStub() {
	if (!("IntersectionObserver" in globalThis)) {
		globalThis.IntersectionObserver =
			StubIntersectionObserver as unknown as typeof IntersectionObserver;
	}
}

/** Tells every observer watching `target` that it came into view (or left it). */
export function fireIntersection(target: Element, isIntersecting = true) {
	for (const observer of live) {
		if (observer.targets.has(target)) observer.fire(target, isIntersecting);
	}
}

/** How many elements are being observed right now (a test of cleanup). */
export const observedCount = () =>
	[...live].reduce((n, o) => n + o.targets.size, 0);

/** The `rootMargin` of the observer watching `target` (how early it fires), or undefined. */
export function rootMarginOf(target: Element) {
	for (const observer of live) {
		if (observer.targets.has(target)) return observer.rootMargin;
	}
	return undefined;
}

/** The `root` (scroll container) of the observer watching `target`; null means the window. */
export function rootOf(target: Element) {
	for (const observer of live) {
		if (observer.targets.has(target)) return observer.root;
	}
	return undefined;
}
