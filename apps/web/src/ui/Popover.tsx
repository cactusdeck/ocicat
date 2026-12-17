import * as RadixPopover from "@radix-ui/react-popover";
import type { ReactNode } from "react";
import styles from "./Popover.module.css";

export interface PopoverProps {
	/** The control that opens it (one element: it receives the open/close behaviour). */
	trigger?: ReactNode;
	/**
	 * Instead of a trigger: the element it is placed against (one element), when something else
	 * opens it, such as a menu item. Pass `open`, `onOpenChange` and `onCloseAutoFocus` with it.
	 */
	anchor?: ReactNode;
	children: ReactNode;
	align?: "start" | "center" | "end";
	/** Names the panel for screen readers. */
	"aria-label": string;
	open?: boolean;
	onOpenChange?(open: boolean): void;
	/** Called as it opens; `preventDefault()` and focus another control than the first one inside. */
	onOpenAutoFocus?(event: Event): void;
	/** Called as it closes; `preventDefault()` keeps focus where it was sent (an anchor has no trigger to go back to). */
	onCloseAutoFocus?(event: Event): void;
}

/** A small floating panel anchored to its trigger. Escape or an outside click closes it and focus returns to the trigger. */
export function Popover({
	trigger,
	anchor,
	children,
	align = "start",
	"aria-label": ariaLabel,
	open,
	onOpenChange,
	onOpenAutoFocus,
	onCloseAutoFocus,
}: PopoverProps) {
	return (
		<RadixPopover.Root
			{...(open !== undefined ? { open } : {})}
			{...(onOpenChange ? { onOpenChange } : {})}
		>
			{anchor !== undefined ? (
				<RadixPopover.Anchor asChild>{anchor}</RadixPopover.Anchor>
			) : (
				<RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
			)}
			<RadixPopover.Portal>
				<RadixPopover.Content
					className={styles.content}
					align={align}
					sideOffset={4}
					collisionPadding={8}
					aria-label={ariaLabel}
					{...(onOpenAutoFocus ? { onOpenAutoFocus } : {})}
					{...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
				>
					{children}
				</RadixPopover.Content>
			</RadixPopover.Portal>
		</RadixPopover.Root>
	);
}
