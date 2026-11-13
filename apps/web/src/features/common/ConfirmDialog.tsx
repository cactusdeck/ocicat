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
}) {
	const t = useT();
	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			{...(returnFocusTo ? { returnFocusTo } : {})}
			title={title}
			description={description}
			footer={
				<>
					<Button onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button variant="danger" loading={pending} onClick={onConfirm}>
						{confirmLabel}
					</Button>
				</>
			}
		>
			{error ? <FormError message={error} /> : null}
		</Dialog>
	);
}
