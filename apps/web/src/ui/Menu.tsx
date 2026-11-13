import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
	type ReactElement,
	type ReactNode,
	type RefObject,
	useRef,
} from "react";
import { modalityProps } from "./inputModality";
import styles from "./Menu.module.css";

/** Passed to `onSelect` so an item can hand focus back to the menu trigger (e.g. after a Dialog). */
export interface MenuSelectContext {
	triggerRef: RefObject<HTMLElement | null>;
}

export type MenuItem =
	| { separator: true }
	| {
			separator?: false;
			id: string;
			label: string;
			onSelect(context: MenuSelectContext): void;
			icon?: ReactNode;
			tone?: "default" | "danger";
			disabled?: boolean;
	  };

export interface MenuProps {
	/** A single focusable element (usually a Button); it receives the menu's ARIA wiring. */
	trigger: ReactElement;
	items: MenuItem[];
	align?: "start" | "center" | "end";
}

export function Menu({ trigger, items, align = "start" }: MenuProps) {
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	return (
		<DropdownMenu.Root>
			<DropdownMenu.Trigger asChild ref={triggerRef}>
				{trigger}
			</DropdownMenu.Trigger>
			<DropdownMenu.Portal>
				<DropdownMenu.Content
					className={styles.content}
					{...modalityProps}
					align={align}
					sideOffset={4}
					loop
				>
					{items.map((item, i) =>
						item.separator ? (
							<DropdownMenu.Separator
								key={`sep-${items.slice(0, i).filter((x) => x.separator).length}`}
								className={styles.separator}
							/>
						) : (
							<DropdownMenu.Item
								key={item.id}
								className={styles.item}
								data-tone={item.tone ?? "default"}
								disabled={item.disabled}
								onSelect={() => item.onSelect({ triggerRef })}
							>
								{item.icon ? (
									<span className={styles.icon}>{item.icon}</span>
								) : null}
								{item.label}
							</DropdownMenu.Item>
						),
					)}
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
	);
}
