import * as RadixDialog from "@radix-ui/react-dialog";
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useRef,
} from "react";
import { useTaskView } from "../../app/taskView";
import { useT } from "../../i18n";
import { useToast } from "../../ui";
import styles from "./TaskSurface.module.css";

/**
 * What holds a task over a list or a board: a side panel or a centered window, as the person chose
 * (`taskView`). A modal dialog either way (focus stays inside, the view behind is inert). Changing
 * the choice only restyles it: what is inside stays mounted, with whatever is being typed.
 */
export function TaskSurface({
	open,
	onClose,
	restoreFocus,
	hasUnsaved,
	unsavedMessage,
	guardEscape = false,
	initialFocus,
	chunk,
	children,
}: {
	open: boolean;
	onClose(): void;
	/** Where the focus goes once it has closed. */
	restoreFocus(): void;
	/** Something typed and not saved yet: a click outside must not close it. */
	hasUnsaved(): boolean;
	/** What the person is told when a click outside (or a guarded Escape) does not close it. */
	unsavedMessage?: string;
	/** Escape does not close it either while something is unsaved (a task being created). */
	guardEscape?: boolean;
	/** What takes the focus when it opens (else the sheet itself, so the reader starts at the top). */
	initialFocus?: RefObject<HTMLElement | null>;
	/** Tells the code of the screen that holds it apart in the build (`data-chunk`). */
	chunk?: string;
	children: ReactNode;
}) {
	const t = useT();
	const toast = useToast();
	const { taskView } = useTaskView();
	const content = useRef<HTMLDivElement>(null);
	// Set while an Escape that reaches the surface (and no menu or list above it) is on its way.
	const escaping = useRef(false);

	function warnUnsaved() {
		toast.show({ title: unsavedMessage ?? t("peek.unsaved"), tone: "info" });
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key !== "Escape" || !escaping.current) return;
		// A field that has something typed in it keeps the Escape (nothing is lost by accident).
		const field = event.target;
		if (
			(field instanceof HTMLInputElement ||
				field instanceof HTMLTextAreaElement) &&
			field.value.trim() !== ""
		)
			return;
		if (
			field instanceof HTMLElement &&
			field.isContentEditable &&
			(field.textContent ?? "").trim() !== ""
		)
			return;
		if (guardEscape && hasUnsaved()) return warnUnsaved();
		onClose();
	}

	return (
		<RadixDialog.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<RadixDialog.Portal>
				<RadixDialog.Overlay className={styles.overlay} />
				<RadixDialog.Content
					ref={content}
					className={styles.surface}
					data-surface={taskView}
					data-shortcut-scope="task"
					data-chunk={chunk}
					aria-describedby={undefined}
					onOpenAutoFocus={(event) => {
						// The reader starts at the top (the title), not on a button.
						event.preventDefault();
						(initialFocus?.current ?? content.current)?.focus();
					}}
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						restoreFocus();
					}}
					onEscapeKeyDown={(event) => {
						// What is being edited gets the Escape first (it stops it); anything else closes.
						event.preventDefault();
						escaping.current = true;
						setTimeout(() => {
							escaping.current = false;
						}, 0);
					}}
					onKeyDown={onKeyDown}
					onInteractOutside={(event) => {
						// A click outside would drop a title, description or comment that is not saved yet.
						if (!hasUnsaved()) return;
						event.preventDefault();
						warnUnsaved();
					}}
				>
					{children}
				</RadixDialog.Content>
			</RadixDialog.Portal>
		</RadixDialog.Root>
	);
}
