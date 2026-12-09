import { useOcicatJson, useWorkspaceTheme } from "../api/queries";
import { useTheme } from "../app/theme";
import { useT } from "../i18n";
import styles from "./BrandMark.module.css";

/**
 * The name the server wrote into `index.html` (`<meta name="ocicat-name">`): what the mark shows
 * until `ocicat.json` arrives, so it never flashes "Ocicat" on an installation with another name.
 */
function nameFromPage(): string | null {
	if (typeof document === "undefined") return null;
	const content = document
		.querySelector('meta[name="ocicat-name"]')
		?.getAttribute("content");
	return content?.trim() ? content : null;
}

/**
 * The installation's mark and name. A logo (the dark one in dark mode, the light one when there is
 * no dark one) replaces the Ocicat tile; with none, the tile stays, in the accent color. Inside a
 * workspace (`workspaceId`) the workspace's own logos win. The name is the installation's, while
 * `ocicat.json` is on its way the app's.
 */
export function BrandMark({
	size = 20,
	workspaceId,
}: {
	size?: number;
	workspaceId?: string | undefined;
}) {
	const t = useT();
	const { resolved } = useTheme();
	const instance = useOcicatJson().data;
	const workspace = useWorkspaceTheme(workspaceId).data;
	const theme =
		workspace && workspace.workspaceId === workspaceId
			? workspace
			: instance?.theme;
	const name = instance?.name ?? nameFromPage() ?? t("app.name");
	const logo =
		(resolved === "dark" ? theme?.logo.dark : null) ?? theme?.logo.light;
	return (
		<span className={styles.mark} style={{ fontSize: size }}>
			{logo ? (
				<img className={styles.logo} src={logo} alt={name} />
			) : (
				<svg
					width="1.2em"
					height="1.2em"
					viewBox="0 0 24 24"
					fill="none"
					aria-hidden="true"
					focusable="false"
				>
					<rect width="24" height="24" rx="7" fill="currentColor" />
					<path
						d="M4.5 12.5h3.4l2.1-5.5 3.8 10 2.1-4.5h3.6"
						stroke="var(--accent-contrast)"
						strokeWidth="1.8"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			)}
			<span data-brand-text aria-hidden={logo ? "true" : undefined}>
				{name}
			</span>
		</span>
	);
}
