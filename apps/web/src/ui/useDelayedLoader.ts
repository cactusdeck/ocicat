import { useEffect, useState } from "react";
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
 * delay.
 */
export function useDelayedLoader(
	loading: boolean,
	timing: { delayMs?: number; holdMs?: number } = {},
): DelayedLoader {
	const delayMs = timing.delayMs ?? LOADING_DELAY_MS;
	const holdMs = timing.holdMs ?? LOADING_ASSEMBLY_MS;
	const [shownAt, setShownAt] = useState<number | null>(null);

	useEffect(() => {
		if (!loading || shownAt !== null) return;
		const timer = setTimeout(() => setShownAt(Date.now()), delayMs);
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
