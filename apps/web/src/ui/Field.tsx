import { createContext, type ReactNode, useContext, useId } from "react";
import styles from "./Field.module.css";
import { AlertIcon } from "./icons";

interface FieldControl {
	id: string;
	describedBy: string | undefined;
	invalid: boolean;
	required: boolean;
}

const FieldContext = createContext<FieldControl | null>(null);

/** Props a control inherits from its surrounding Field (empty outside one). */
export function useFieldControl(): Partial<FieldControl> {
	return useContext(FieldContext) ?? {};
}

export interface FieldProps {
	label: string;
	error?: string | undefined;
	hint?: string | undefined;
	required?: boolean;
	children: ReactNode;
}

export function Field({
	label,
	error,
	hint,
	required = false,
	children,
}: FieldProps) {
	const id = useId();
	const hintId = hint ? `${id}-hint` : undefined;
	const errorId = error ? `${id}-error` : undefined;
	const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
	return (
		<FieldContext.Provider
			value={{ id, describedBy, invalid: Boolean(error), required }}
		>
			<div className={styles.field}>
				<label htmlFor={id} className={styles.label}>
					{label}
					{required ? (
						<span aria-hidden="true" className={styles.star}>
							{" *"}
						</span>
					) : null}
				</label>
				{children}
				{hint ? (
					<p id={hintId} className={styles.hint}>
						{hint}
					</p>
				) : null}
				{error ? (
					<p id={errorId} role="alert" className={styles.error}>
						<AlertIcon size={14} />
						{error}
					</p>
				) : null}
			</div>
		</FieldContext.Provider>
	);
}
