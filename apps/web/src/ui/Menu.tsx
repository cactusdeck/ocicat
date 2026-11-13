import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { ReactElement, ReactNode } from "react";
import styles from "./Menu.module.css";

export type MenuItem =
	| { separator: true }
	| {
			separator?: false;
			label: string;
			onSelect(): void;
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
	return (
		<DropdownMenu.Root>
			<DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
			<DropdownMenu.Portal>
				<DropdownMenu.Content
					className={styles.content}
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
								key={item.label}
								className={styles.item}
								data-tone={item.tone ?? "default"}
								disabled={item.disabled}
								onSelect={item.onSelect}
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
