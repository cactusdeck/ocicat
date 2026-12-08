import { PulsoError } from "@cactusdeck/pulso-shared";

interface Schema<T> {
	safeParse(input: unknown):
		| { success: true; data: T }
		| {
				success: false;
				error: { issues: { path: PropertyKey[]; message: string }[] };
		  };
}

/**
 * Validates a query string or URL parameter with a shared schema; a failure is
 * a `validation` PulsoError naming the field (and the closed list, if any).
 */
export function parseWith<T>(
	schema: Schema<T>,
	raw: unknown,
	opts: { field?: string; valid?: readonly string[] } = {},
): T {
	const result = schema.safeParse(raw);
	if (result.success) return result.data;
	const first = result.error.issues[0];
	const field = opts.field ?? first?.path.map(String).join(".") ?? "";
	const why = first?.message ?? "";
	throw new PulsoError(
		"validation",
		{
			es: `Valor no válido${field ? ` en «${field}»` : ""}: ${why}`.trim(),
			en: `Invalid value${field ? ` in «${field}»` : ""}: ${why}`.trim(),
		},
		{ field, ...(opts.valid ? { valid: opts.valid } : {}) },
	);
}
