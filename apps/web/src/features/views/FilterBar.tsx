import type { FilterField, TaskFilter } from "@cactusdeck/pulso-shared";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { AddFilterMenu } from "./AddFilterMenu";
import { ConditionPicker } from "./ConditionPicker";
import styles from "./FilterBar.module.css";
import {
	fieldLabel,
	filterSentence,
	type SentenceCondition,
	valueOptions,
} from "./filterSentence";
import { type Scope, scopeLookups } from "./TaskScope";
import type { ViewState } from "./viewState";

/** How long typing pauses before the text goes to the address and the server. */
const SEARCH_DELAY_MS = 250;

type Condition = TaskFilter["conditions"][number];

/** The text field: the address changes 250 ms after the last key, replacing the entry instead of adding one. */
function SearchField({
	value,
	onChange,
}: {
	value: string;
	onChange(text: string): void;
}) {
	const t = useT();
	const [text, setText] = useState(value);
	const latest = useRef(onChange);
	latest.current = onChange;
	// The address can change under us (clearing, Back): follow it.
	useEffect(() => {
		setText((current) => (current.trim() === value ? current : value));
	}, [value]);
	useEffect(() => {
		if (text.trim() === value) return;
		const timer = setTimeout(
			() => latest.current(text.trim()),
			SEARCH_DELAY_MS,
		);
		return () => clearTimeout(timer);
	}, [text, value]);
	return (
		<input
			type="search"
			className={styles.search}
			value={text}
			placeholder={t("filter.search")}
			aria-label={t("filter.search")}
			autoComplete="off"
			maxLength={200}
			onChange={(e) => setText(e.target.value)}
		/>
	);
}

/**
 * The filter of a view as a sentence ("Tareas donde asignada a es yo y prioridad no es Baja"), each
 * condition a button that opens its picker, plus the text search, "Añadir filtro", the count of
 * what is shown and "Limpiar filtros". Everything lives in the address (see `useViewState`).
 * `counts` come from the server: nothing is counted here.
 */
export function FilterBar({
	scope,
	view,
	counts,
}: {
	scope: Scope;
	view: ViewState;
	counts?: { total: number; scopeTotal: number } | undefined;
}) {
	const t = useT();
	const { filter } = view.config;
	const lookups = useMemo(() => scopeLookups(scope), [scope]);
	const sentence = filterSentence(filter, lookups, t);
	const [draft, setDraft] = useState<FilterField | null>(null);
	const addRef = useRef<HTMLButtonElement>(null);
	const [focusAdd, setFocusAdd] = useState(0);
	useEffect(() => {
		if (focusAdd > 0) addRef.current?.focus();
	}, [focusAdd]);
	const backToAdd = () => setFocusAdd((n) => n + 1);

	const conditions: SentenceCondition[] = [...sentence];
	const pending = draft !== null && !sentence.some((c) => c.field === draft);
	if (draft !== null && pending) {
		conditions.push({
			field: draft,
			label: fieldLabel(draft, t),
			op: "is",
			values: [],
		});
	}
	const hasFilter = filter.conditions.length > 0 || filter.q !== undefined;

	const change = (conditions: Condition[]) =>
		view.setFilter({ ...filter, conditions });
	const edit = (
		field: FilterField,
		apply: (c: Condition) => Condition | null,
	) => {
		const current = filter.conditions.find((c) => c.field === field) ?? {
			field,
			op: "is" as const,
			values: [],
		};
		const next = apply(current);
		const rest = filter.conditions.filter((c) => c.field !== field);
		const exists = filter.conditions.some((c) => c.field === field);
		if (next === null) {
			change(rest);
			backToAdd();
		} else if (exists) {
			change(filter.conditions.map((c) => (c.field === field ? next : c)));
		} else {
			change([...rest, next]);
		}
	};
	const withValues = (c: Condition, values: string[]) =>
		values.length === 0 ? null : { ...c, values };

	return (
		<fieldset className={styles.bar}>
			<legend className={styles.srOnly}>{t("filter.bar")}</legend>
			<div className={styles.sentence}>
				{conditions.length === 0 ? (
					<span className={styles.all}>{t("filter.all")}</span>
				) : (
					<>
						<span className={styles.intro}>{t("filter.intro")}</span>{" "}
					</>
				)}
				{conditions.map((condition, i) => (
					<Fragment key={condition.field}>
						{i > 0 ? (
							<>
								{" "}
								<span className={styles.and}>{t("filter.and")}</span>{" "}
							</>
						) : null}
						<ConditionPicker
							condition={condition}
							options={valueOptions(condition.field, lookups, t)}
							defaultOpen={pending && condition.field === draft}
							onToggle={(id, on) =>
								edit(condition.field, (c) =>
									withValues(
										c,
										on ? [...c.values, id] : c.values.filter((v) => v !== id),
									),
								)
							}
							onRemoveValue={(id) =>
								edit(condition.field, (c) =>
									withValues(
										c,
										c.values.filter((v) => v !== id),
									),
								)
							}
							onOperator={(op) => edit(condition.field, (c) => ({ ...c, op }))}
							onRemove={() => {
								setDraft(null);
								edit(condition.field, () => null);
							}}
							onClose={() => {
								if (pending && condition.field === draft) {
									setDraft(null);
									backToAdd();
								}
							}}
						/>
					</Fragment>
				))}
				<AddFilterMenu
					ref={addRef}
					used={conditions.map((c) => c.field)}
					onPick={setDraft}
				/>
			</div>
			<div className={styles.tools}>
				<SearchField
					value={filter.q ?? ""}
					onChange={(q) =>
						view.setFilter({
							conditions: filter.conditions,
							...(q === "" ? {} : { q }),
						})
					}
				/>
				{counts ? (
					<output className={styles.showing}>
						{t("filter.showing", {
							shown: counts.total,
							total: counts.scopeTotal,
						})}
					</output>
				) : null}
				{hasFilter ? (
					<Button
						size="sm"
						variant="ghost"
						onClick={() => {
							view.clear();
							backToAdd();
						}}
					>
						{t("filter.clear")}
					</Button>
				) : null}
			</div>
		</fieldset>
	);
}
