import { type RefObject, useCallback, useRef, useState } from "react";
import type { MenuSelectContext } from "./Menu";

export interface MenuDialog {
	/** Use as a Menu item's `onSelect`: opens the dialog and remembers the menu trigger. */
	openFrom(context: MenuSelectContext): void;
	/** Spread onto <Dialog />. Closing returns focus to the menu trigger. */
	dialogProps: {
		open: boolean;
		onOpenChange(open: boolean): void;
		returnFocusTo: RefObject<HTMLElement | null>;
	};
}

/**
 * The row-actions pattern: a Menu item opens a Dialog.
 * The item unmounts as the menu closes, so focus must go back to the trigger instead.
 *
 *   const remove = useMenuDialog();
 *   <Menu trigger={...} items={[{ id: "remove", label: t("..."), onSelect: remove.openFrom }]} />
 *   <Dialog {...remove.dialogProps} title={t("...")} />
 */
export function useMenuDialog(): MenuDialog {
	const [open, onOpenChange] = useState(false);
	const returnFocusTo = useRef<HTMLElement | null>(null);
	const openFrom = useCallback((context: MenuSelectContext) => {
		returnFocusTo.current = context.triggerRef.current;
		onOpenChange(true);
	}, []);
	return { openFrom, dialogProps: { open, onOpenChange, returnFocusTo } };
}
