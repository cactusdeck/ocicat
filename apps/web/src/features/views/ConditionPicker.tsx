import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Button, Popover } from "../../ui";
import { BotIcon } from "../../ui/icons";
import { CheckRow } from "../common/CheckRow";
import styles from "./FilterBar.module.css";
import type { SentenceCondition } from "./filterSentence";
import { MAX_FILTER_VALUES } from "./viewState";

export interface ConditionOption {
	id: string;
	label: string;
	agent?: boolean;
}

/** The name, and for an agent a bot icon plus " (agente)" for screen readers. */
function Named({
	label,
	agent,
}: {
	label: string;
	agent?: boolean | undefined;
}) {
	const t = useT();
	if (!agent) return <>{label}</>;
	return (
		<>
			<BotIcon size={12} />
			{label} <span className={styles.srOnly}>({t("filter.agentMark")})</span>
		</>
	);
}

/** Longer lists than this get a text field to narrow them. */
const FILTER_FROM = 8;

const plain = (s: string) =>
	s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * One condition of the sentence as a button, and the panel it opens: the values as checkboxes, "es"
 * or "no es", and "Quitar". Unchecking the last value removes the condition (a condition cannot
 * have no value).
 */
export function ConditionPicker({
	condition,
	options,
	defaultOpen = false,
	onToggle,
	onOperator,
	onRemoveValue,
	onRemove,
	onClose,
}: {
	condition: SentenceCondition;
	options: ConditionOption[];
	defaultOpen?: boolean;
	onToggle(id: string, on: boolean): void;
	onOperator(op: "is" | "is_not"): void;
	/** Takes out a value that no longer exists. */
	onRemoveValue(id: string): void;
	onRemove(): void;
	/** The panel closed (Escape, outside click or after removing). */
	onClose(): void;
}) {
	const t = useT();
	const panel = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(defaultOpen);
	const [query, setQuery] = useState("");
	const chosen = new Set(condition.values.map((v) => v.id));
	const missing = condition.values.filter((v) => v.missing);
	const needle = plain(query.trim());
	const shown = options.filter(
		(o) => needle === "" || plain(o.label).includes(needle),
	);
	const full = chosen.size >= MAX_FILTER_VALUES;

	function onKeyDown(event: KeyboardEvent) {
		const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (step === undefined) return;
		if ((event.target as HTMLElement).getAttribute("type") === "radio") return;
		const stops = [
			...(panel.current?.querySelectorAll<HTMLElement>(
				"input[type='search'], input[type='checkbox']:not(:disabled), button:not(:disabled)",
			) ?? []),
		];
		const at = stops.indexOf(document.activeElement as HTMLElement);
		event.preventDefault();
		if (at === -1) return;
		stops[at + step]?.focus();
	}

	return (
		<Popover
			aria-label={t("filter.editing", { field: condition.label })}
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				setQuery("");
				if (!next) onClose();
			}}
			trigger={
				<button
					type="button"
					className={styles.condition}
					aria-haspopup="dialog"
				>
					<span className={styles.field}>{condition.label}</span>{" "}
					<span className={styles.op}>
						{t(condition.op === "is" ? "filter.is" : "filter.isNot")}
					</span>{" "}
					{condition.values.length === 0 ? (
						<span aria-hidden="true">…</span>
					) : (
						condition.values.flatMap((value, i): ReactNode[] => [
							...(i > 0
								? [
										" ",
										<span key={`or-${value.id}`} className={styles.op}>
											{t("filter.or")}
										</span>,
										" ",
									]
								: []),
							value.missing ? (
								<s key={value.id} className={styles.missing}>
									{value.label}
								</s>
							) : (
								<em key={value.id} className={styles.value}>
									<Named label={value.label} agent={value.agent} />
								</em>
							),
						])
					)}
				</button>
			}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys only move focus between real controls */}
			<div ref={panel} onKeyDown={onKeyDown} className={styles.panel}>
				{options.length >= FILTER_FROM ? (
					<div className={styles.panelFilter}>
						<input
							type="search"
							className={styles.panelInput}
							value={query}
							aria-label={t("filter.valuesFilter")}
							placeholder={t("filter.valuesFilter")}
							autoComplete="off"
							onChange={(e) => setQuery(e.target.value)}
						/>
					</div>
				) : null}
				<div className={styles.values}>
					{shown.length === 0 ? (
						<p className={styles.noValues}>{t("filter.noValues")}</p>
					) : (
						shown.map((option) => (
							<CheckRow
								key={option.id}
								checked={chosen.has(option.id)}
								disabled={full && !chosen.has(option.id)}
								onChange={(on) => onToggle(option.id, on)}
							>
								<Named label={option.label} agent={option.agent} />
							</CheckRow>
						))
					)}
					{missing.map((value) => (
						<div key={value.id} className={styles.missingRow}>
							<s className={styles.missing}>{value.label}</s>
							<Button
								size="sm"
								variant="ghost"
								aria-label={`${t("filter.remove")} ${value.label}`}
								onClick={() => onRemoveValue(value.id)}
							>
								{t("filter.remove")}
							</Button>
						</div>
					))}
				</div>
				<div className={styles.panelFoot}>
					<fieldset className={styles.operator}>
						<legend className={styles.srOnly}>{t("filter.operator")}</legend>
						{(["is", "is_not"] as const).map((op) => (
							<label key={op} className={styles.opChoice}>
								<input
									type="radio"
									name={`op-${condition.field}`}
									checked={condition.op === op}
									onChange={() => onOperator(op)}
								/>
								<span>{t(op === "is" ? "filter.is" : "filter.isNot")}</span>
							</label>
						))}
					</fieldset>
					<Button size="sm" variant="ghost" onClick={onRemove}>
						{t("filter.remove")}
					</Button>
				</div>
			</div>
		</Popover>
	);
}
