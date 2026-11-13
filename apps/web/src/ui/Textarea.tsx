import { forwardRef, type TextareaHTMLAttributes } from "react";
import { useFieldControl } from "./Field";
import styles from "./Textarea.module.css";

export interface TextareaProps
	extends TextareaHTMLAttributes<HTMLTextAreaElement> {
	invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
	function Textarea({ invalid, className, id, required, ...rest }, ref) {
		const field = useFieldControl();
		const describedBy = [field.describedBy, rest["aria-describedby"]]
			.filter(Boolean)
			.join(" ");
		return (
			<textarea
				rows={3}
				{...rest}
				ref={ref}
				id={id ?? field.id}
				required={required ?? field.required}
				aria-describedby={describedBy || undefined}
				aria-invalid={invalid || field.invalid || undefined}
				className={
					className ? `${styles.textarea} ${className}` : styles.textarea
				}
			/>
		);
	},
);
