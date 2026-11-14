import { createContext, useContext } from "react";
import type { MenuSelectContext } from "../../ui";

export interface PaletteValue {
	/** Opens the command palette; from a menu item, focus goes back to the menu's trigger. */
	openPalette(from?: MenuSelectContext): void;
	/** Opens the list of shortcuts. */
	openHelp(from?: MenuSelectContext): void;
}

const none: PaletteValue = { openPalette() {}, openHelp() {} };

export const PaletteContext = createContext<PaletteValue>(none);

export const usePalette = () => useContext(PaletteContext);
