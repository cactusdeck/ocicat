import type { ColorName } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { ColorPicker, colorVars, Popover } from "../../ui";
import styles from "./ColorPopover.module.css";

/** A swatch that opens the palette; picking a colour closes it. `label` names both the button and the panel. */
export function ColorPopover({
	value,
	onChange,
	label,
}: {
	value: ColorName;
	onChange(next: ColorName): void;
	label: string;
}) {
	const [open, setOpen] = useState(false);
	return (
		<Popover
			aria-label={label}
			open={open}
			onOpenChange={setOpen}
			trigger={
				<button
					type="button"
					className={styles.swatch}
					style={colorVars(value)}
					aria-label={label}
				/>
			}
		>
			<div className={styles.panel}>
				<ColorPicker
					value={value}
					aria-label={label}
					onChange={(next) => {
						onChange(next);
						setOpen(false);
					}}
				/>
			</div>
		</Popover>
	);
}
