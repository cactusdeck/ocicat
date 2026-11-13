import { useCallback, useEffect, useRef, useState } from "react";
import type { MessageKey } from "../../i18n";
import {
	describeError,
	type ErrorTarget,
	type FieldErrors,
} from "./validation";

/** Field-level and form-level errors for one form, and focus on the first invalid field. */
export function useFormErrors(fields: readonly string[] = []) {
	const formRef = useRef<HTMLFormElement>(null);
	const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
	const [formError, setFormError] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		if (attempt === 0) return;
		formRef.current
			?.querySelector<HTMLElement>('[aria-invalid="true"]')
			?.focus();
	}, [attempt]);

	const clear = useCallback(() => {
		setFieldErrors({});
		setFormError(null);
	}, []);

	const fail = useCallback((errors: FieldErrors) => {
		setFieldErrors(errors);
		setFormError(null);
		setAttempt((n) => n + 1);
	}, []);

	const failFrom = useCallback(
		(error: unknown, unauthenticated?: MessageKey): ErrorTarget => {
			const target = describeError(error, {
				fields,
				...(unauthenticated ? { unauthenticated } : {}),
			});
			setFieldErrors(
				target.field ? { [target.field.name]: target.field.message } : {},
			);
			setFormError(target.form ?? null);
			setAttempt((n) => n + 1);
			return target;
		},
		[fields],
	);

	return { formRef, fieldErrors, formError, clear, fail, failFrom };
}
