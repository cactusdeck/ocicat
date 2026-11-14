import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
	type ReactElement,
	type ReactNode,
	type RefObject,
	useRef,
} from "react";
import { CheckIcon } from "./icons";
import { modalityProps } from "./inputModality";
import styles from "./Menu.module.css";
import { ariaKeys, formatKeys } from "./shortcutKeys";

/** Passed to `onSelect` so an item can hand focus back to the menu trigger (e.g. after a Dialog). */
export interface MenuSelectContext {
	triggerRef: RefObject<HTMLElement | null>;
}

export type MenuItem =
	| { separator: true }
	| { heading: string; separator?: false; shortcut?: string }
	| {
			separator?: false;
			heading?: undefined;
			id: string;
			label: string;
			onSelect(context: MenuSelectContext): void;
			icon?: ReactNode;
			tone?: "default" | "danger";
			disabled?: boolean;
			/** Set (true or false) for a choice among several: the item becomes a checkable one. */
			checked?: boolean;
			/** The keys that do the same from the keyboard, as the shortcut table writes them ("m", "mod+k"); shown on the right. */
			shortcut?: string;
	  };

export interface MenuProps {
	/** A single focusable element (usually a Button); it receives the menu's ARIA wiring. */
	trigger: ReactElement;
	items: MenuItem[];
	align?: "start" | "center" | "end";
	/** Called as the menu closes; `preventDefault()` keeps focus where the chosen item sent it. */
	onCloseAutoFocus?(event: Event): void;
}

export function Menu({
	trigger,
	items,
	align = "start",
	onCloseAutoFocus,
}: MenuProps) {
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
					{...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
				>
					{items.map((item, i) => {
						if (item.separator) {
							return (
								<DropdownMenu.Separator
									key={`sep-${items.slice(0, i).filter((x) => x.separator).length}`}
									className={styles.separator}
								/>
							);
						}
						if (item.heading !== undefined) {
							return (
								<DropdownMenu.Label
									key={`head-${item.heading}`}
									className={styles.heading}
								>
									<span className={styles.label}>{item.heading}</span>
									{item.shortcut ? <Hint keys={item.shortcut} /> : null}
								</DropdownMenu.Label>
							);
						}
						const content = (
							<>
								{item.icon ? (
									<span className={styles.icon}>{item.icon}</span>
								) : null}
								<span className={styles.label}>{item.label}</span>
								{item.shortcut ? <Hint keys={item.shortcut} /> : null}
							</>
						);
						if (item.checked !== undefined) {
							return (
								<DropdownMenu.CheckboxItem
									key={item.id}
									className={styles.item}
									data-tone={item.tone ?? "default"}
									disabled={item.disabled}
									{...keyShortcuts(item.shortcut)}
									checked={item.checked}
									onSelect={() => item.onSelect({ triggerRef })}
								>
									{content}
									<DropdownMenu.ItemIndicator className={styles.check}>
										<CheckIcon size={14} />
									</DropdownMenu.ItemIndicator>
								</DropdownMenu.CheckboxItem>
							);
						}
						return (
							<DropdownMenu.Item
								key={item.id}
								className={styles.item}
								data-tone={item.tone ?? "default"}
								disabled={item.disabled}
								{...keyShortcuts(item.shortcut)}
								onSelect={() => item.onSelect({ triggerRef })}
							>
								{content}
							</DropdownMenu.Item>
						);
					})}
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
	);
}

const keyShortcuts = (keys: string | undefined) =>
	keys ? { "aria-keyshortcuts": ariaKeys(keys) } : {};

/** The keys of an option, drawn at its right edge; the option itself carries them for assistive technology. */
function Hint({ keys }: { keys: string }) {
	return (
		<kbd className={styles.shortcut} data-shortcut-hint="">
			{formatKeys(keys)}
		</kbd>
	);
}
