import { PulsoError } from "@cactusdeck/pulso-shared";

interface Schema<T> {
	safeParse(input: unknown):
		| { success: true; data: T }
		| {
				success: false;
				error: { issues: { path: PropertyKey[]; message: string }[] };
		  };
}

/** Parses service input; a failure becomes a `validation` PulsoError naming the field. */
export function parseInput<T>(schema: Schema<T>, input: unknown): T {
	const result = schema.safeParse(input);
	if (result.success) return result.data;
	const issues = result.error.issues.map((i) => ({
		field: i.path.map(String).join("."),
		path: i.path.map(String),
		message: i.message,
	}));
	const first = issues[0];
	throw new PulsoError(
		"validation",
		`Valor no válido${first?.field ? ` en «${first.field}»` : ""}: ${first?.message ?? ""}`.trim(),
		{ field: first?.field, issues },
	);
}
