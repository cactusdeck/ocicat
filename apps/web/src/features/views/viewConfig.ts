import type { ViewConfig } from "@cactusdeck/pulso-shared";

/** The same view written one way only: conditions and their values in order, the text trimmed. */
function canonical(config: ViewConfig, ignoreLayout: boolean): string {
	const conditions = config.filter.conditions
		.map((c) => ({ field: c.field, op: c.op, values: [...c.values].sort() }))
		.sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));
	return JSON.stringify([
		ignoreLayout ? null : config.layout,
		conditions,
		config.filter.q?.trim() || null,
		config.sort.field,
		config.sort.dir,
		config.groupBy,
		// A view saved before lanes has none.
		config.lanes ?? "none",
	]);
}

/**
 * Whether two configs describe the same view. Addresses are not compared as text: the order of
 * conditions or of the values inside one, and a missing text against an empty one, do not matter.
 * `ignoreLayout` is for places where the layout is not a choice (the workspace's views are lists).
 */
export function sameConfig(
	a: ViewConfig,
	b: ViewConfig,
	options: { ignoreLayout?: boolean } = {},
): boolean {
	const ignore = options.ignoreLayout === true;
	return canonical(a, ignore) === canonical(b, ignore);
}
