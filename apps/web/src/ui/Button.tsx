import { type ButtonHTMLAttributes, forwardRef } from "react";
import styles from "./Button.module.css";
import { Spinner } from "./Spinner";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: "primary" | "secondary" | "ghost" | "danger";
	size?: "md" | "sm";
	loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
	function Button(
		{
			variant = "secondary",
			size = "md",
			loading = false,
			type = "button",
			disabled,
			className,
			children,
			...rest
		},
		ref,
	) {
		return (
			<button
				{...rest}
				ref={ref}
				type={type}
				disabled={disabled || loading}
				aria-busy={loading || undefined}
				data-variant={variant}
				data-size={size}
				data-loading={loading || undefined}
				className={className ? `${styles.button} ${className}` : styles.button}
			>
				{loading ? <Spinner size={14} decorative /> : null}
				{children}
			</button>
		);
	},
);
