import type { ThemeDTO } from "@cactusdeck/pulso-shared";
import { themeToCss } from "@cactusdeck/pulso-shared";
import { useEffect } from "react";
import { usePulsoJson, useWorkspaceTheme } from "../api/queries";

/*
 * The installation's colors arrive as `/theme.css` (a stylesheet link in `index.html`, so the first
 * paint is already right). A workspace may have its own accent: its colors are one more `<style>`
 * at the end of `<head>`, written with the same selectors (`html:root`), so it wins by order and
 * leaving the space just removes it. Only `themeToCss` is imported: the color engine itself stays in
 * the chunk of the appearance settings.
 */

const STYLE_ID = "pulso-workspace-theme";

/** Paints a workspace's theme over the installation's; `null` takes it away. */
export function applyWorkspaceTheme(theme: ThemeDTO | null): void {
	const current = document.getElementById(STYLE_ID);
	if (!theme) {
		current?.remove();
		return;
	}
	const css = themeToCss(theme.colors);
	const style = current ?? document.createElement("style");
	style.id = STYLE_ID;
	if (style.textContent !== css) style.textContent = css;
	// Always the last child: whatever else the page appended meanwhile must not outrank it.
	if (document.head.lastElementChild !== style) document.head.append(style);
}

const THEME_LINK = 'link[rel="stylesheet"][href^="/theme.css"]';

/** Makes every tab fetch `/theme.css` again by giving it a new address (the file itself is cached by version). */
export function setThemeLinkVersion(version: number): void {
	const link = document.head.querySelector<HTMLLinkElement>(THEME_LINK);
	const href = `/theme.css?v=${version}`;
	if (link && link.getAttribute("href") !== href)
		link.setAttribute("href", href);
}

/** Keeps the page's `/theme.css` link on the version `ocicat.json` reports (mounted once, for every screen). */
export function ThemeLinkSync() {
	const version = usePulsoJson().data?.theme.version;
	useEffect(() => {
		if (version !== undefined) setThemeLinkVersion(version);
	}, [version]);
	return null;
}

/** Paints the theme of `workspaceId` while it is the one being looked at; leaving removes it. */
export function usePaintWorkspaceTheme(workspaceId: string | undefined): void {
	const { data, isError } = useWorkspaceTheme(workspaceId);
	const theme = data && data.workspaceId === workspaceId ? data : null;
	useEffect(() => {
		// While the next space's theme loads, the previous one stays: no flash of the installation's colors.
		if (theme) applyWorkspaceTheme(theme);
		else if (!workspaceId || isError) applyWorkspaceTheme(null);
	}, [theme, workspaceId, isError]);
	useEffect(() => () => applyWorkspaceTheme(null), []);
}
