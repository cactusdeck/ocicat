import { FILTER_FIELDS, type FilterField } from "@cactusdeck/pulso-shared";
import { forwardRef, useRef } from "react";
import { useT } from "../../i18n";
import { Button, Menu } from "../../ui";
import { PlusIcon } from "../../ui/icons";
import { ariaKeys } from "../../ui/shortcutKeys";
import { keysOf } from "../palette/shortcuts";
import { fieldLabel } from "./filterSentence";

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Añadir filtro": a menu of the fields that no condition uses yet. */
export const AddFilterMenu = forwardRef<
	HTMLButtonElement,
	{
		used: readonly FilterField[];
		/** The fields this scope can filter by; all of them when left out. */
		offered?: readonly FilterField[];
		onPick(field: FilterField): void;
	}
>(function AddFilterMenu({ used, offered = FILTER_FIELDS, onPick }, ref) {
	const t = useT();
	const picked = useRef(false);
	const items = FILTER_FIELDS.filter(
		(f) => offered.includes(f) && !used.includes(f),
	).map((field) => ({
		id: field,
		label: upperFirst(fieldLabel(field, t)),
		onSelect: () => {
			picked.current = true;
			onPick(field);
		},
	}));
	return (
		<Menu
			trigger={
				<Button
					ref={ref}
					size="sm"
					variant="ghost"
					aria-keyshortcuts={ariaKeys(keysOf("add-filter"))}
					disabled={items.length === 0}
				>
					<PlusIcon size={14} />
					{t("filter.add")}
				</Button>
			}
			items={items}
			onCloseAutoFocus={(event) => {
				// A chosen field opens its picker, which takes the focus; the button gets it back otherwise.
				if (picked.current) event.preventDefault();
				picked.current = false;
			}}
		/>
	);
});
