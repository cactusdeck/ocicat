/**
 * How long the loading mark that `index.html` draws before the JavaScript (`[data-boot-mark]`)
 * has been running, its 300 ms delay included, or `null` when it is not in the page. Only React's
 * first render can see it: that render reads it, then replaces `#root` (and the mark) on commit.
 * The first loader of the app uses it to carry on where the boot mark is: no new delay and the
 * same moment of the loop.
 */
export function bootMarkElapsed(): number | null {
	if (typeof document === "undefined") return null;
	const mark = document.querySelector("[data-boot-mark]");
	const time = mark?.getAnimations?.()[0]?.currentTime;
	return typeof time === "number" && Number.isFinite(time) ? time : null;
}
