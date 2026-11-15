// Plain data, no imports of runtime code: the web reads it at startup without loading the schemas.
import type { PrioritiesAppearance } from "../schemas/appearance";

/** What the app shows today. */
export const DEFAULT_PRIORITY_APPEARANCE: PrioritiesAppearance = {
	urgent: { color: null, icon: "alert" },
	high: { color: null, icon: "bars-3" },
	medium: { color: null, icon: "bars-2" },
	low: { color: null, icon: "bars-1" },
	none: { color: null, icon: "dash" },
};
