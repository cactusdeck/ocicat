import { ApiError } from "../../api/client";
import { type MessageKey, t } from "../../i18n";

/** The slice of a zod schema the forms need (the web package does not depend on zod itself). */
interface Issue {
	code: string;
	path: PropertyKey[];
	minimum?: number | bigint;
	maximum?: number | bigint;
	format?: string;
}
export interface Schema<T> {
	safeParse(
		value: unknown,
	):
		| { success: true; data: T }
		| { success: false; error: { issues: Issue[] } };
}

export type FieldErrors = Record<string, string>;

function issueMessage(issue: Issue): string {
	switch (issue.code) {
		case "too_small":
			return Number(issue.minimum) <= 1
				? t("validation.required")
				: t("validation.tooShort", { min: Number(issue.minimum) });
		case "too_big":
			return t("validation.tooLong", { max: Number(issue.maximum) });
		case "invalid_format":
			return issue.format === "email"
				? t("validation.email")
				: t("validation.slug");
		default:
			return t("validation.invalid");
	}
}

/**
 * Checks `values` with a shared input schema (same rules as the server). `required` names the
 * fields that must be filled even where the schema would treat them as optional.
 */
export function validate<T>(
	schema: Schema<T>,
	values: Record<string, unknown>,
	required: readonly string[] = [],
): { ok: true; data: T } | { ok: false; errors: FieldErrors } {
	const errors: FieldErrors = {};
	for (const name of required) {
		if (String(values[name] ?? "").trim() === "") {
			errors[name] = t("validation.required");
		}
	}
	const parsed = schema.safeParse(values);
	if (!parsed.success) {
		for (const issue of parsed.error.issues) {
			const name = String(issue.path[0] ?? "");
			if (name && !(name in errors)) errors[name] = issueMessage(issue);
		}
	}
	if (Object.keys(errors).length > 0) return { ok: false, errors };
	if (!parsed.success) return { ok: false, errors: {} };
	return { ok: true, data: parsed.data };
}

export interface ErrorTarget {
	field?: { name: string; message: string };
	form?: string;
}

/**
 * Where a failed request is shown. Server messages are shown as they arrive: every request says
 * the language on screen, so the server already answers in it. The few codes the UI knows get
 * their own translated text.
 */
export function describeError(
	error: unknown,
	options: { fields?: readonly string[]; unauthenticated?: MessageKey } = {},
): ErrorTarget {
	if (!(error instanceof ApiError)) return { form: t("errors.generic") };
	if (error.code === "network") return { form: t("errors.network") };
	if (error.code === "rate_limited") return { form: t("errors.rateLimited") };
	if (error.code === "storage_full") return { form: t("errors.storageFull") };
	if (error.code === "too_large") return { form: t("errors.tooLarge") };
	if (error.code === "timeout") return { form: t("errors.timeout") };
	if (error.code === "unauthenticated" && options.unauthenticated) {
		return { form: t(options.unauthenticated) };
	}
	const name = error.details?.field;
	if (
		error.code === "validation" &&
		typeof name === "string" &&
		options.fields?.includes(name)
	) {
		return { field: { name, message: error.message } };
	}
	return { form: error.message };
}
