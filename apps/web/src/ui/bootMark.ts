/**
 * How long the loading mark that `index.html` draws before the JavaScript (`[data-boot-mark]`, or
 * the installation's uploaded animation, `[data-boot-custom]`) has been running, its 300 ms delay
 * included, or `null` when it is not in the page. Only React's first render can see it: that render reads it, then replaces `#root` (and the mark) on commit.
 * The first loader of the app uses it to carry on where the boot mark is: no new delay and the
 * same moment of the loop.
 */
export function bootMarkElapsed(): number | null {
	if (typeof document === "undefined") return null;
	// The installation's own animation (`[data-boot-custom]`) when it is the one drawn, else the
	// CSS mark: the one hidden has no running animation.
	for (const mark of document.querySelectorAll(
		"[data-boot-custom], [data-boot-mark]",
	)) {
		const time = mark.getAnimations?.()[0]?.currentTime;
		if (typeof time === "number" && Number.isFinite(time)) return time;
	}
	return null;
}

/**
 * The address of the installation's own animation `index.html` drew before the JavaScript, read
 * once as the app starts (React replaces `#root`, and the image with it, on its first render): the
 * loaders show it until `ocicat.json` says which one to show.
 */
const BOOT_CUSTOM_IMAGE =
	typeof document === "undefined"
		? null
		: (document.querySelector("[data-boot-custom]")?.getAttribute("src") ??
			null);

export function bootCustomImage(): string | null {
	return BOOT_CUSTOM_IMAGE;
}
