import { useCallback, useRef, useState } from "react";
import type { MenuSelectContext } from "../../ui";

/**
 * One dialog per page for a list of rows, driven by "which row is selected".
 * The dialog (and the mutation inside it) lives above the rows, so it survives the
 * row being removed by the very refetch the action causes; per-call callbacks keep firing.
 *
 *   const remove = useTargetDialog<Member>();
 *   <Menu items={[{ id: "remove", onSelect: remove.openFor(member), ... }]} />
 *   <Dialog {...remove.dialogProps} title={remove.item?.name} />
 */
export function useTargetDialog<T>() {
	const [state, setState] = useState<{ item: T | null; open: boolean }>({
		item: null,
		open: false,
	});
	const returnFocusTo = useRef<HTMLElement | null>(null);

	/** A Menu item's `onSelect`: opens the dialog for `item`; cancelling returns focus to the menu trigger. */
	const openFor = useCallback(
		(item: T) => (context: MenuSelectContext) => {
			returnFocusTo.current = context.triggerRef.current;
			setState({ item, open: true });
		},
		[],
	);
	const close = useCallback(() => setState((s) => ({ ...s, open: false })), []);
	/** After the action succeeded the trigger is gone: focus goes to the page heading instead. */
	const finish = useCallback(() => {
		const heading = document.querySelector<HTMLElement>("main h1");
		if (heading) returnFocusTo.current = heading;
		close();
	}, [close]);

	return {
		/** The selected row; kept after closing so the dialog can finish its exit. */
		item: state.item,
		open: state.open,
		openFor,
		close,
		finish,
		dialogProps: {
			open: state.open,
			onOpenChange: (open: boolean) => {
				if (!open) close();
			},
			returnFocusTo,
		},
	};
}

export type TargetDialog<T> = ReturnType<typeof useTargetDialog<T>>;
