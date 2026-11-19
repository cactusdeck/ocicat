import type { RefObject } from "react";
import { useT } from "../../i18n";
import { Button, Dialog } from "../../ui";
import { FormError } from "./FormError";

/** A destructive action named in plain words, with the failure (if any) shown inside. */
export function ConfirmDialog({
	open,
	onOpenChange,
	returnFocusTo,
	title,
	description,
	confirmLabel,
	onConfirm,
	pending,
	error,
	tone = "danger",
	cancelLabel,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	returnFocusTo?: RefObject<HTMLElement | null>;
	title: string;
	description: string;
	confirmLabel: string;
	onConfirm(): void;
	pending: boolean;
	error: string | null;
	/** Danger for what cannot be undone; primary for a plain yes/no. */
	tone?: "danger" | "primary";
	/** The way back, when "Cancelar" would read like the action itself. */
	cancelLabel?: string;
}) {
	const t = useT();
	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			{...(returnFocusTo ? { returnFocusTo } : {})}
			title={title}
			description={description}
			confirm
			footer={
				<>
					<Button onClick={() => onOpenChange(false)}>
						{cancelLabel ?? t("common.cancel")}
					</Button>
					<Button variant={tone} loading={pending} onClick={onConfirm}>
						{confirmLabel}
					</Button>
				</>
			}
		>
			{error ? <FormError message={error} /> : null}
		</Dialog>
	);
}
