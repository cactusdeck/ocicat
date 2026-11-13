import * as RadixDialog from "@radix-ui/react-dialog";
import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { useT } from "../i18n";
import styles from "./Dialog.module.css";
import { CloseIcon } from "./icons";

export interface DialogProps {
	open: boolean;
	onOpenChange(open: boolean): void;
	title: string;
	description?: string;
	children?: ReactNode;
	footer?: ReactNode;
	/** Where focus goes on close when the opener is gone (e.g. a menu item). Defaults to the opener. */
	returnFocusTo?: RefObject<HTMLElement | null>;
}

export function Dialog({
	open,
	onOpenChange,
	title,
	description,
	children,
	footer,
	returnFocusTo,
}: DialogProps) {
	const t = useT();
	// Controlled dialogs have no Radix trigger, so remember who had focus when it opened.
	// A layout effect runs before Radix's own (passive) effects move focus inside.
	const opener = useRef<HTMLElement | null>(null);
	useLayoutEffect(() => {
		if (open && document.activeElement instanceof HTMLElement) {
			opener.current = document.activeElement;
		}
	}, [open]);
	return (
		<RadixDialog.Root open={open} onOpenChange={onOpenChange}>
			<RadixDialog.Portal>
				<RadixDialog.Overlay className={styles.overlay} />
				<RadixDialog.Content
					className={styles.content}
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						// The opener may have unmounted (a menu item), so prefer the explicit target.
						const target = [returnFocusTo?.current, opener.current].find(
							(el) => el?.isConnected,
						);
						target?.focus();
					}}
					{...(description ? {} : { "aria-describedby": undefined })}
				>
					<header className={styles.header}>
						<div className={styles.heading}>
							<RadixDialog.Title className={styles.title}>
								{title}
							</RadixDialog.Title>
							{description ? (
								<RadixDialog.Description className={styles.description}>
									{description}
								</RadixDialog.Description>
							) : null}
						</div>
					</header>
					{children ? <div className={styles.body}>{children}</div> : null}
					{footer ? <footer className={styles.footer}>{footer}</footer> : null}
					{/* Last in DOM so initial focus lands on the first control, not on "close". */}
					<RadixDialog.Close
						className={styles.close}
						aria-label={t("ui.dialog.close")}
					>
						<CloseIcon />
					</RadixDialog.Close>
				</RadixDialog.Content>
			</RadixDialog.Portal>
		</RadixDialog.Root>
	);
}
