import { PulsoError } from "@cactusdeck/pulso-shared";

interface Schema<T> {
	safeParse(input: unknown):
		| { success: true; data: T }
		| {
				success: false;
				error: { issues: Issue[] };
		  };
}

interface Issue {
	path: PropertyKey[];
	message: string;
	/** The allowed values of an enum or literal (zod `invalid_value`). */
	values?: readonly unknown[];
	/** A refinement over a closed list puts the list in `params.valid`. */
	params?: { valid?: readonly unknown[]; es?: string };
}

/** The closed list an issue was checked against, if any. */
const validOf = (i: Issue): readonly unknown[] | undefined =>
	i.params?.valid ?? i.values;

/**
 * Parses service input; a failure becomes a `validation` PulsoError naming the
 * field, with `details.valid` when the value had to come from a closed list.
 */
export function parseInput<T>(schema: Schema<T>, input: unknown): T {
	const result = schema.safeParse(input);
	if (result.success) return result.data;
	const issues = result.error.issues.map((i) => ({
		field: i.path.map(String).join("."),
		path: i.path.map(String),
		message: i.message,
	}));
	const first = issues[0];
	const firstIssue = result.error.issues[0];
	const valid = firstIssue ? validOf(firstIssue) : undefined;
	// A schema message is English; `params.es` gives the Spanish of one that has it.
	const why = first?.message ?? "";
	const whyEs = firstIssue?.params?.es ?? why;
	throw new PulsoError(
		"validation",
		{
			es: `Valor no válido${first?.field ? ` en «${first.field}»` : ""}: ${whyEs}`.trim(),
			en: `Invalid value${first?.field ? ` in «${first.field}»` : ""}: ${why}`.trim(),
		},
		{ field: first?.field, issues, ...(valid ? { valid: [...valid] } : {}) },
	);
}
