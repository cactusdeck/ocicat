import { useEffect } from "react";
import { useLocation } from "react-router";
import { focusHeading } from "./focusHeading";

/** Navigation state that asks the page it lands on to focus its heading (the control that was used is gone). */
export const FOCUS_HEADING_STATE = { focusHeading: true } as const;

export function useFocusHeadingOnArrival() {
	const state = useLocation().state as { focusHeading?: boolean } | null;
	const wanted = state?.focusHeading === true;
	useEffect(() => {
		if (wanted) focusHeading();
	}, [wanted]);
}
