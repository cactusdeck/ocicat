const ID = "ocicat-live";

/**
 * Says `text` to screen readers, politely, without showing anything: one visually hidden status
 * region for the whole page, made the first time it is needed. The same text twice in a row is
 * announced twice (the region is emptied first).
 */
export function announce(text: string): void {
	let region = document.getElementById(ID);
	if (!region) {
		region = document.createElement("div");
		region.id = ID;
		region.setAttribute("role", "status");
		region.setAttribute("aria-live", "polite");
		region.setAttribute("aria-atomic", "true");
		Object.assign(region.style, {
			position: "absolute",
			width: "1px",
			height: "1px",
			overflow: "hidden",
			clip: "rect(0 0 0 0)",
			whiteSpace: "nowrap",
		});
		document.body.append(region);
	}
	const target = region;
	target.textContent = "";
	setTimeout(() => {
		target.textContent = text;
	}, 50);
}
