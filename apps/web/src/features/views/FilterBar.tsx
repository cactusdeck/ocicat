import {
	FILTER_FIELDS,
	type FilterField,
	type TaskFilter,
} from "@cactusdeck/pulso-shared";
import {
	Fragment,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { openControl } from "../palette/openControl";
import { keysOf } from "../palette/shortcuts";
import { useShortcut } from "../palette/useShortcuts";
import { useShell } from "../shell/ShellContext";
import { AddFilterMenu } from "./AddFilterMenu";
import { ConditionPicker } from "./ConditionPicker";
import styles from "./FilterBar.module.css";
import {
	type ConditionField,
	fieldLabel,
	filterSentence,
	type SentenceCondition,
	valueOptions,
} from "./filterSentence";
import { type Scope, scopeLookups } from "./TaskScope";
import type { ViewState } from "./viewState";

/** Statuses belong to each project: a view of the whole workspace filters by their category instead. */
const WORKSPACE_FIELDS = FILTER_FIELDS.filter(
	(f) => f !== "status" && f !== "cycle",
);
/** Cycles belong to each project, and only where they are on. */
const projectFields = (cyclesOn: boolean) =>
	FILTER_FIELDS.filter((f) => f !== "cycle" || cyclesOn);

/** Tells this code apart in the build: it loads with each page that shows the bar, never at startup. */
const CHUNK_MARKER = "pulso-filter-bar";

/** How long typing pauses before the text goes to the address and the server. */
const SEARCH_DELAY_MS = 250;

type Condition = TaskFilter["conditions"][number];

/** The text field: the address changes 250 ms after the last key, replacing the entry instead of adding one. */
function SearchField({
	value,
	onChange,
	inputRef,
}: {
	value: string;
	onChange(text: string): void;
	inputRef: RefObject<HTMLInputElement | null>;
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
			ref={inputRef}
			type="search"
			className={styles.search}
			value={text}
			placeholder={t("filter.search")}
			aria-label={t("filter.search")}
			autoComplete="off"
			aria-keyshortcuts={keysOf("focus-search")}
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
	countsFailed = false,
	onRetryCounts,
	exclude = [],
}: {
	scope: Scope;
	view: ViewState;
	/** Fields the page fixes by itself (the cycle on a cycle's page): they are not offered. */
	exclude?: readonly FilterField[];
	counts?: { total: number; scopeTotal: number } | undefined;
	/** The counts could not be loaded (and there are none to keep showing). */
	countsFailed?: boolean;
	onRetryCounts?: () => void;
}) {
	const t = useT();
	const { isGuest } = useShell();
	const { filter } = view.config;
	const lookups = useMemo(() => scopeLookups(scope), [scope]);
	const sentence = filterSentence(filter, lookups, t);
	const [draft, setDraft] = useState<ConditionField | null>(null);
	const addRef = useRef<HTMLButtonElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	// `/` goes to the text of the filter and `f` opens "Añadir filtro".
	useShortcut("focus-search", () => searchRef.current?.focus(), true, 1);
	useShortcut("add-filter", () => openControl(addRef.current), true, 1);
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
			label: fieldLabel(draft, t, lookups),
			op: "is",
			values: [],
		});
	}
	const hasFilter = filter.conditions.length > 0 || filter.q !== undefined;

	const edit = (
		field: ConditionField,
		apply: (c: Condition) => Condition | null,
	) => {
		let removed = false;
		view.setFilter((current) => {
			const existing = current.conditions.find((c) => c.field === field);
			const next = apply(existing ?? { field, op: "is", values: [] });
			removed = next === null;
			const rest = current.conditions.filter((c) => c.field !== field);
			if (next === null) return { ...current, conditions: rest };
			return {
				...current,
				conditions: existing
					? current.conditions.map((c) => (c.field === field ? next : c))
					: [...rest, next],
			};
		});
		if (removed) {
			setDraft(null);
			backToAdd();
		}
	};
	const withValues = (c: Condition, values: string[]) =>
		values.length === 0 ? null : { ...c, values };

	return (
		<fieldset className={styles.bar} data-chunk={CHUNK_MARKER}>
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
							onRemove={() => edit(condition.field, () => null)}
							onClose={() => {
								if (condition.field !== draft) return;
								// The draft has done its job once the picker closes: with values it is a
								// real condition now, and must not come back as an empty one after Back.
								setDraft(null);
								if (pending) backToAdd();
							}}
						/>
					</Fragment>
				))}
				<AddFilterMenu
					ref={addRef}
					used={conditions.map((c) => c.field)}
					offered={(scope.project
						? projectFields(scope.project.cyclesEnabled)
						: WORKSPACE_FIELDS
					).filter(
						// A guest does not see milestones: there is nothing to filter by.
						(f) => !exclude.includes(f) && (f !== "milestone" || !isGuest),
					)}
					customFields={scope.fields ?? []}
					onPick={setDraft}
				/>
			</div>
			<div className={styles.tools}>
				<SearchField
					inputRef={searchRef}
					value={filter.q ?? ""}
					onChange={(q) =>
						view.setFilter({
							conditions: filter.conditions,
							...(q === "" ? {} : { q }),
						})
					}
				/>
				{/* One live region for good: its text changes in place, so screen readers announce it. */}
				<output className={styles.showing}>
					{counts
						? t("filter.showing", {
								shown: counts.total,
								total: counts.scopeTotal,
							})
						: countsFailed
							? t("filter.countsError")
							: ""}
				</output>
				{countsFailed && !counts && onRetryCounts ? (
					<Button size="sm" variant="ghost" onClick={onRetryCounts}>
						{t("filter.countsRetry")}
					</Button>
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
