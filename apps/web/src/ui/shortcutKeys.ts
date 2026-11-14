/** Whether the person is on a Mac (⌘ instead of Ctrl). Read at use, so a test can change it. */
export function isMac(): boolean {
	if (typeof navigator === "undefined") return false;
	const nav = navigator as Navigator & {
		userAgentData?: { platform?: string };
	};
	const platform = nav.platform || nav.userAgentData?.platform || "";
	return /mac|iphone|ipad/i.test(platform);
}

const SPECIAL: Record<string, string> = {
	enter: "Enter",
	escape: "Esc",
	space: "Space",
};

/**
 * Keys as the table writes them ("c", "g p", "mod+k") to what is drawn on screen: "C", "G P",
 * "⌘K" on a Mac and "Ctrl K" elsewhere.
 */
export function formatKeys(keys: string, mac: boolean = isMac()): string {
	return keys
		.split(" ")
		.map((step) =>
			step
				.split("+")
				.map((part) => {
					if (part === "mod") return mac ? "⌘" : "Ctrl";
					return SPECIAL[part] ?? part.toUpperCase();
				})
				.join(mac ? "" : " "),
		)
		.join(" ");
}

/** The same keys in the syntax of `aria-keyshortcuts` ("Control+K", "G P"). */
export function ariaKeys(keys: string, mac: boolean = isMac()): string {
	return keys
		.split(" ")
		.map((step) =>
			step
				.split("+")
				.map((part) => {
					if (part === "mod") return mac ? "Meta" : "Control";
					return SPECIAL[part] ?? part.toUpperCase();
				})
				.join("+"),
		)
		.join(" ");
}
