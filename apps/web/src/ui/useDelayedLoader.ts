import { useEffect, useRef, useState } from "react";
import { bootMarkElapsed } from "./bootMark";
import { LOADING_ASSEMBLY_MS, LOADING_DELAY_MS } from "./LoadingMark";

export interface DelayedLoader {
	/** The caller must keep its loading area (the content is not ready, or the mark is still forming). */
	blocking: boolean;
	/** Draw the loading mark. */
	visible: boolean;
}

/**
 * When to draw the loading mark for a load: nothing for a load shorter than `delayMs`; once drawn,
 * it stays until `holdMs` after it appeared (the mark has fully formed) even if loading ended
 * sooner, so it never flashes half built. Loading again while it is still up keeps it, with no new
 * delay. A load that is under way when the app starts carries on from the mark `index.html` drew
 * before the JavaScript: already shown, it stays shown (and is held from when it first appeared);
 * not yet shown, only the rest of the delay is left.
 */
export function useDelayedLoader(
	loading: boolean,
	timing: { delayMs?: number; holdMs?: number } = {},
): DelayedLoader {
	const delayMs = timing.delayMs ?? LOADING_DELAY_MS;
	const holdMs = timing.holdMs ?? LOADING_ASSEMBLY_MS;
	const [boot] = useState(() => (loading ? bootMarkElapsed() : null));
	const [shownAt, setShownAt] = useState<number | null>(() =>
		boot !== null && boot >= delayMs ? Date.now() - (boot - delayMs) : null,
	);
	// When the boot mark would have appeared, for the first wait only.
	const bootDeadline = useRef(
		boot !== null && boot < delayMs ? Date.now() + delayMs - boot : null,
	);

	useEffect(() => {
		if (!loading) bootDeadline.current = null;
		if (!loading || shownAt !== null) return;
		const deadline = bootDeadline.current;
		const timer = setTimeout(
			() => {
				bootDeadline.current = null;
				setShownAt(Date.now());
			},
			deadline === null ? delayMs : Math.max(0, deadline - Date.now()),
		);
		return () => clearTimeout(timer);
	}, [loading, shownAt, delayMs]);

	useEffect(() => {
		if (loading || shownAt === null) return;
		const timer = setTimeout(
			() => setShownAt(null),
			Math.max(0, shownAt + holdMs - Date.now()),
		);
		return () => clearTimeout(timer);
	}, [loading, shownAt, holdMs]);

	const visible = shownAt !== null;
	return { blocking: loading || visible, visible };
}
