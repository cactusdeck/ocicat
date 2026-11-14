import { forwardRef, type InputHTMLAttributes } from "react";
import { useFieldControl } from "./Field";
import styles from "./Input.module.css";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
	invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
	{ invalid, className, id, required, ...rest },
	ref,
) {
	const field = useFieldControl();
	const describedBy = [field.describedBy, rest["aria-describedby"]]
		.filter(Boolean)
		.join(" ");
	return (
		<input
			{...rest}
			ref={ref}
			id={id ?? field.id}
			required={required ?? field.required}
			aria-describedby={describedBy || undefined}
			aria-keyshortcuts={rest["aria-keyshortcuts"] ?? field.keyShortcuts}
			aria-invalid={invalid || field.invalid || undefined}
			className={className ? `${styles.input} ${className}` : styles.input}
		/>
	);
});
