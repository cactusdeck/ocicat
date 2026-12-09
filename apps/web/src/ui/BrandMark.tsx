import { useOcicatJson, useWorkspaceTheme } from "../api/queries";
import { useTheme } from "../app/theme";
import { useT } from "../i18n";
import styles from "./BrandMark.module.css";

/**
 * The Ocicat cat drawn on the 24-unit tile, the same polygons as `public/favicon.svg` (a test holds
 * them equal): above the eyes (ears, brow) and below them (cheeks, muzzle); the eyes are the gap.
 */
export const OCICAT_CAT = [
	"10.7,13.5 8.4,11.6 6.2,12.7 5,11 5.6,4.6 10,8 14,8 18.4,4.6 19,11 17.8,12.7 15.6,11.6 13.3,13.5",
	"12,20 9.8,19.7 6.6,17.6 4.4,14 5.1,10.4 6.2,12.7 8.7,14.6 10.7,13.5 11,12.6 13,12.6 13.3,13.5 15.3,14.6 17.8,12.7 18.9,10.4 19.6,14 17.4,17.6 14.2,19.7",
] as const;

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
					{OCICAT_CAT.map((points) => (
						<polygon
							key={points}
							points={points}
							fill="var(--accent-contrast)"
						/>
					))}
				</svg>
			)}
			<span data-brand-text aria-hidden={logo ? "true" : undefined}>
				{name}
			</span>
		</span>
	);
}
