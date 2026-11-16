import {
	type CustomFieldDTO,
	type CycleDTO,
	DUE_BUCKETS,
	type FilterField,
	isCustomFieldFilter,
	type MilestoneDTO,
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

/** A built-in field, or `cf:<id>` for a custom one. */
export type ConditionField = FilterField | `cf:${string}`;

const isCustom = (field: ConditionField): field is `cf:${string}` =>
	isCustomFieldFilter(field);
const customId = (field: `cf:${string}`) => field.slice("cf:".length);

/** The kinds of custom field a filter can use. */
export const FILTERABLE_KINDS: readonly CustomFieldDTO["kind"][] = [
	"select",
	"person",
];

export interface SentenceLookups {
	statuses: NameLookup;
	people: NameLookup;
	labels: NameLookup;
	projects: NameLookup;
	/** The epics of the project (a view of the whole workspace has none); `name` is their title. */
	epics?: NameLookup;
	/** The milestones of the workspace by id, in the server's order (target date, then name); none for a guest. */
	milestones?: ReadonlyMap<string, Pick<MilestoneDTO, "name">>;
	/** The cycles of the project by id (a view of the whole workspace has none). */
	cycles?: ReadonlyMap<string, Pick<CycleDTO, "name" | "number" | "startDate">>;
	/** The custom fields of the project by id; absent while they load (or on a view of the whole workspace). */
	fields?: ReadonlyMap<string, CustomFieldDTO>;
	/** `cf:` conditions the server left out of the last search because their field no longer exists. */
	ignored?: ReadonlySet<string>;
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

const isAgent = (field: ConditionField, id: string, lookups: SentenceLookups) =>
	field === "assignee" && lookups.people.get(id)?.kind === "agent";

export interface SentenceCondition {
	field: ConditionField;
	/** The field as a phrase ("asignada a"). */
	label: string;
	op: "is" | "is_not";
	values: SentenceValue[];
}

/** The custom field a `cf:` condition names; `null` when it is gone, `undefined` while they load. */
function customField(
	field: `cf:${string}`,
	lookups: SentenceLookups,
): CustomFieldDTO | null | undefined {
	if (lookups.ignored?.has(field)) return null;
	if (!lookups.fields) return undefined;
	return lookups.fields.get(customId(field)) ?? null;
}

export function fieldLabel(
	field: ConditionField,
	t: Translate,
	lookups?: SentenceLookups,
): string {
	if (!isCustom(field)) return t(`filter.field.${field}` as MessageKey);
	const def = lookups ? customField(field, lookups) : undefined;
	if (def === null) return t("filter.fieldDeleted");
	return def?.name ?? t("filter.unknown");
}

function customValueLabel(
	field: `cf:${string}`,
	id: string,
	lookups: SentenceLookups,
	t: Translate,
): string | null {
	const def = customField(field, lookups);
	if (def === undefined) return t("filter.unknown");
	if (def === null) return null;
	if (id === "none") return t("filter.value.noValue");
	if (def.kind === "select")
		return def.options.find((o) => o.id === id)?.name ?? null;
	return (
		lookups.people.get(id)?.name ??
		(lookups.unavailable?.has("assignee") ? t("filter.unknown") : null)
	);
}

/** The text of one value of one field, or null when the id names nothing. */
function valueLabel(
	field: ConditionField,
	id: string,
	lookups: SentenceLookups,
	t: Translate,
): string | null {
	if (isCustom(field)) return customValueLabel(field, id, lookups, t);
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
		case "cycle": {
			if (id === "none") return t("filter.value.noCycle");
			if (id === "current") return t("filter.value.currentCycle");
			const cycle = lookups.cycles?.get(id);
			if (cycle)
				return cycle.name ?? t("cycles.default", { number: cycle.number });
			return lookups.unavailable?.has(field) ? t("filter.unknown") : null;
		}
		case "milestone":
			if (id === "none") return t("filter.value.noMilestone");
			return (
				lookups.milestones?.get(id)?.name ??
				(lookups.unavailable?.has(field) ? t("filter.unknown") : null)
			);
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
	return filter.conditions.map((condition) => {
		const field = condition.field as ConditionField;
		return {
			field,
			label: fieldLabel(field, t, lookups),
			op: condition.op,
			values: condition.values.map((id) => {
				const label = valueLabel(field, id, lookups, t);
				return label === null
					? { id, label: t("filter.missing"), missing: true }
					: {
							id,
							label,
							missing: false,
							...(isAgent(field, id, lookups) ? { agent: true } : {}),
						};
			}),
		};
	});
}

/** Every value a person can pick for `field`, in the order they should be offered. */
export function valueOptions(
	field: ConditionField,
	lookups: SentenceLookups,
	t: Translate,
): { id: string; label: string; agent?: boolean }[] {
	const named = (lookup: NameLookup, first: string[] = []) => [
		...first,
		...[...lookup.keys()].filter((id) => !first.includes(id)),
	];
	const ids: readonly string[] = (() => {
		if (isCustom(field)) {
			const def = customField(field, lookups);
			if (!def) return [];
			return def.kind === "select"
				? ["none", ...def.options.map((o) => o.id)]
				: named(lookups.people, ["none"]);
		}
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
			case "cycle":
				return [
					"current",
					"none",
					...[...(lookups.cycles ?? [])]
						.sort(([, a], [, b]) => (a.startDate < b.startDate ? -1 : 1))
						.map(([id]) => id),
				];
			case "milestone":
				return ["none", ...(lookups.milestones?.keys() ?? [])];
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
