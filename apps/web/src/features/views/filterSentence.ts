import {
	DUE_BUCKETS,
	type FilterField,
	isCustomFieldFilter,
	PRIORITIES,
	STATUS_CATEGORIES,
	TASK_TYPES,
	type TaskFilter,
} from "@cactusdeck/pulso-shared";
import type { MessageKey, t as translate } from "../../i18n";

type Translate = typeof translate;

/** What names an id: only a `name` is needed, so people, statuses, labels and projects all fit. */
export type NameLookup = ReadonlyMap<
	string,
	{
		name: string /** Only people have it: "agent" gets a marker. */;
		kind?: string;
	}
>;

export interface SentenceLookups {
	statuses: NameLookup;
	people: NameLookup;
	labels: NameLookup;
	projects: NameLookup;
	/** The epics of the project (a view of the whole workspace has none); `name` is their title. */
	epics?: NameLookup;
	/** Fields whose names could not be loaded: their ids read "…", not "(no disponible)". */
	unavailable?: ReadonlySet<FilterField>;
}

export interface SentenceValue {
	id: string;
	label: string;
	/** The id names something that no longer exists (or that this person cannot see). */
	missing: boolean;
	/** An agent member (not a person): drawn with an icon and read as "agente". */
	agent?: boolean;
}

const isAgent = (field: FilterField, id: string, lookups: SentenceLookups) =>
	field === "assignee" && lookups.people.get(id)?.kind === "agent";

export interface SentenceCondition {
	field: FilterField;
	/** The field as a phrase ("asignada a"). */
	label: string;
	op: "is" | "is_not";
	values: SentenceValue[];
}

export const fieldLabel = (field: FilterField, t: Translate) =>
	t(`filter.field.${field}` as MessageKey);

/** The text of one value of one field, or null when the id names nothing. */
function valueLabel(
	field: FilterField,
	id: string,
	lookups: SentenceLookups,
	t: Translate,
): string | null {
	switch (field) {
		case "priority":
			return (PRIORITIES as readonly string[]).includes(id)
				? t(`priority.${id}` as MessageKey)
				: null;
		case "statusCategory":
			return (STATUS_CATEGORIES as readonly string[]).includes(id)
				? t(`statuses.category.${id}` as MessageKey)
				: null;
		case "due":
			return (DUE_BUCKETS as readonly string[]).includes(id)
				? t(`filter.due.${id}` as MessageKey)
				: null;
		case "assignee":
			if (id === "me") return t("filter.value.me");
			if (id === "none") return t("filter.value.noAssignee");
			return (
				lookups.people.get(id)?.name ??
				(lookups.unavailable?.has(field) ? t("filter.unknown") : null)
			);
		case "label":
			if (id === "none") return t("filter.value.noLabel");
			return (
				lookups.labels.get(id)?.name ??
				(lookups.unavailable?.has(field) ? t("filter.unknown") : null)
			);
		case "status":
			return lookups.statuses.get(id)?.name ?? null;
		case "project":
			return lookups.projects.get(id)?.name ?? null;
		case "type":
			return (TASK_TYPES as readonly string[]).includes(id)
				? t(`task.type.${id}` as MessageKey)
				: null;
		case "epic":
			if (id === "none") return t("filter.value.noEpic");
			return (
				lookups.epics?.get(id)?.name ??
				(lookups.unavailable?.has(field) ? t("filter.unknown") : null)
			);
	}
}

/** The conditions of a filter as words, ready to show; pure, so it tests without a screen. */
export function filterSentence(
	filter: TaskFilter,
	lookups: SentenceLookups,
	t: Translate,
): SentenceCondition[] {
	// `cf:` (custom field) conditions get their words with the field screens (plan task 7).
	return filter.conditions.flatMap((condition) => {
		const field = condition.field;
		if (isCustomFieldFilter(field)) return [];
		return [
			{
				field: field as FilterField,
				label: fieldLabel(field as FilterField, t),
				op: condition.op,
				values: condition.values.map((id) => {
					const label = valueLabel(field as FilterField, id, lookups, t);
					return label === null
						? { id, label: t("filter.missing"), missing: true }
						: {
								id,
								label,
								missing: false,
								...(isAgent(field as FilterField, id, lookups)
									? { agent: true }
									: {}),
							};
				}),
			},
		];
	});
}

/** Every value a person can pick for `field`, in the order they should be offered. */
export function valueOptions(
	field: FilterField,
	lookups: SentenceLookups,
	t: Translate,
): { id: string; label: string; agent?: boolean }[] {
	const named = (lookup: NameLookup, first: string[] = []) => [
		...first,
		...[...lookup.keys()].filter((id) => !first.includes(id)),
	];
	const ids: readonly string[] = (() => {
		switch (field) {
			case "priority":
				return PRIORITIES;
			case "statusCategory":
				return STATUS_CATEGORIES;
			case "due":
				return DUE_BUCKETS;
			case "assignee":
				return named(lookups.people, ["me", "none"]);
			case "label":
				return named(lookups.labels, ["none"]);
			case "status":
				return named(lookups.statuses);
			case "project":
				return named(lookups.projects);
			case "type":
				return TASK_TYPES;
			case "epic":
				return named(lookups.epics ?? new Map(), ["none"]);
		}
	})();
	return ids.map((id) => ({
		id,
		label: valueLabel(field, id, lookups, t) ?? id,
		...(isAgent(field, id, lookups) ? { agent: true } : {}),
	}));
}
