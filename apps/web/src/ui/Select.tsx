import * as RadixSelect from "@radix-ui/react-select";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { useFieldControl } from "./Field";
import { CheckIcon, ChevronDownIcon } from "./icons";
import { modalityProps } from "./inputModality";
import styles from "./Select.module.css";

export interface SelectOption {
	value: string;
	label: string;
	/** Decorative mark before the label, in the list and in the closed control. */
	icon?: ReactNode;
	disabled?: boolean;
}

export interface SelectProps {
	options: SelectOption[];
	value: string;
	onValueChange(value: string): void;
	placeholder?: string;
	disabled?: boolean;
	invalid?: boolean;
	id?: string;
	"aria-label"?: string;
	/** More help for the control, besides its Field's hint and error. */
	"aria-describedby"?: string;
}

export function Select({
	options,
	value,
	onValueChange,
	placeholder,
	disabled,
	invalid,
	id,
	"aria-label": ariaLabel,
	"aria-describedby": ariaDescribedBy,
}: SelectProps) {
	const t = useT();
	const field = useFieldControl();
	const describedBy =
		[field.describedBy, ariaDescribedBy].filter(Boolean).join(" ") || undefined;
	return (
		<RadixSelect.Root
			value={value}
			onValueChange={onValueChange}
			disabled={disabled}
			required={field.required}
		>
			<RadixSelect.Trigger
				id={id ?? field.id}
				className={styles.trigger}
				aria-label={ariaLabel}
				aria-describedby={describedBy}
				aria-keyshortcuts={field.keyShortcuts}
				aria-invalid={invalid || field.invalid || undefined}
			>
				<RadixSelect.Value
					placeholder={placeholder ?? t("ui.select.placeholder")}
				/>
				<RadixSelect.Icon className={styles.chevron}>
					<ChevronDownIcon />
				</RadixSelect.Icon>
			</RadixSelect.Trigger>
			<RadixSelect.Portal>
				<RadixSelect.Content
					className={styles.content}
					{...modalityProps}
					position="popper"
					sideOffset={4}
				>
					<RadixSelect.Viewport className={styles.viewport}>
						{options.map((o) => (
							<RadixSelect.Item
								key={o.value}
								value={o.value}
								disabled={o.disabled}
								className={styles.item}
							>
								<RadixSelect.ItemText>
									{o.icon ? (
										<span className={styles.optionIcon}>{o.icon}</span>
									) : null}
									{o.label}
								</RadixSelect.ItemText>
								<RadixSelect.ItemIndicator className={styles.check}>
									<CheckIcon />
								</RadixSelect.ItemIndicator>
							</RadixSelect.Item>
						))}
					</RadixSelect.Viewport>
				</RadixSelect.Content>
			</RadixSelect.Portal>
		</RadixSelect.Root>
	);
}
