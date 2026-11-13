import * as RadixPopover from "@radix-ui/react-popover";
import type { ReactNode } from "react";
import styles from "./Popover.module.css";

export interface PopoverProps {
	/** The control that opens it (one element: it receives the open/close behaviour). */
	trigger: ReactNode;
	children: ReactNode;
	align?: "start" | "center" | "end";
	/** Names the panel for screen readers. */
	"aria-label": string;
	open?: boolean;
	onOpenChange?(open: boolean): void;
}

/** A small floating panel anchored to its trigger. Escape or an outside click closes it and focus returns to the trigger. */
export function Popover({
	trigger,
	children,
	align = "start",
	"aria-label": ariaLabel,
	open,
	onOpenChange,
}: PopoverProps) {
	return (
		<RadixPopover.Root
			{...(open !== undefined ? { open } : {})}
			{...(onOpenChange ? { onOpenChange } : {})}
		>
			<RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
			<RadixPopover.Portal>
				<RadixPopover.Content
					className={styles.content}
					align={align}
					sideOffset={4}
					collisionPadding={8}
					aria-label={ariaLabel}
				>
					{children}
				</RadixPopover.Content>
			</RadixPopover.Portal>
		</RadixPopover.Root>
	);
}
