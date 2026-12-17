import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";
import styles from "./Tabs.module.css";

export interface TabsProps {
	tabs: { id: string; label: string }[];
	value: string;
	onValueChange(id: string): void;
	"aria-label": string;
	/** `line`: a row of words underlined when chosen, for a heading over a section. */
	variant?: "segmented" | "line";
	/** The active panel's content. */
	children: ReactNode;
}

/** Segmented tabs with automatic activation and roving focus (←/→/Home/End). */
export function Tabs({
	tabs,
	value,
	onValueChange,
	"aria-label": ariaLabel,
	variant = "segmented",
	children,
}: TabsProps) {
	const base = useId();
	const list = useRef<HTMLDivElement>(null);

	function onKeyDown(event: KeyboardEvent) {
		const index = tabs.findIndex((tab) => tab.id === value);
		const last = tabs.length - 1;
		const next = {
			ArrowRight: index === last ? 0 : index + 1,
			ArrowLeft: index === 0 ? last : index - 1,
			Home: 0,
			End: last,
		}[event.key];
		if (next === undefined) return;
		event.preventDefault();
		const target = tabs[next];
		if (!target) return;
		onValueChange(target.id);
		list.current
			?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(target.id)}"]`)
			?.focus();
	}

	return (
		<div className={styles.tabs} data-variant={variant}>
			<div
				ref={list}
				role="tablist"
				aria-label={ariaLabel}
				className={styles.list}
				onKeyDown={onKeyDown}
			>
				{tabs.map((tab) => (
					<button
						key={tab.id}
						type="button"
						role="tab"
						id={`${base}-tab-${tab.id}`}
						data-tab={tab.id}
						aria-selected={tab.id === value}
						aria-controls={`${base}-panel`}
						tabIndex={tab.id === value ? 0 : -1}
						className={styles.tab}
						onClick={() => onValueChange(tab.id)}
					>
						{tab.label}
					</button>
				))}
			</div>
			<div
				role="tabpanel"
				id={`${base}-panel`}
				aria-labelledby={`${base}-tab-${value}`}
				className={styles.panel}
			>
				{children}
			</div>
		</div>
	);
}
