import { type CSSProperties, useState } from "react";
import { useOcicatJson, useWorkspaceTheme } from "../api/queries";
import { useT } from "../i18n";
import { BrandMark, OCICAT_CAT } from "./BrandMark";
import { bootCustomImage, bootMarkElapsed } from "./bootMark";
import styles from "./LoadingMark.module.css";
import { useReducedMotion } from "./useReducedMotion";

/**
 * The Ocicat cat of `BrandMark` (`OCICAT_CAT`) cut into five pieces on the same 24-unit tile, in
 * the order they unfold: left ear, right ear, brow, left cheek, right cheek. The muzzle is split
 * down its middle, half with each cheek, so the face closes when the last piece lands. A test holds
 * their union equal to the brand mark. The mark's two polygons overlap in two places: a sliver at
 * the outer corner of each eye (the cheek's tip runs up into the ear), shared out half to the ear
 * and half to the cheek; and the nose, which rises into the brow and goes with the cheeks (the brow
 * keeps a notch for it). Every corner of the mark is kept, and no two pieces overlap except the
 * cheeks: each reaches 0.3 past the middle of the muzzle, under the other, so no gap opens there
 * while the second one lands.
 */
export const LOADING_PIECES = [
	"5,11 5.6,4.6 10,8 8.4,11.6 6.2,12.7 5.1,10.4",
	"14,8 15.6,11.6 17.8,12.7 18.9,10.4 19,11 18.4,4.6",
	"10,8 14,8 15.6,11.6 13.3,13.5 13,12.6 11,12.6 10.7,13.5 8.4,11.6",
	"12,20 9.8,19.7 6.6,17.6 4.4,14 5.016,10.834 5,11 5.1,10.4 6.2,12.7 8.7,14.6 10.7,13.5 11,12.6 12.3,12.6 12.3,19.959",
	"11.7,12.6 13,12.6 13.3,13.5 15.3,14.6 17.8,12.7 18.9,10.4 19,11 18.984,10.834 19.6,14 17.4,17.6 14.2,19.7 12,20 11.7,19.959",
] as const satisfies readonly [string, string, string, string, string];

/** Nothing is drawn for a load shorter than this. */
export const LOADING_DELAY_MS = 300;
/** Time from the mark appearing until every piece is in place (once shown, it stays this long). */
export const LOADING_ASSEMBLY_MS = 900;
/** One loop: tile, five pieces, a hold on the whole mark, a fade (LoadingMark.module.css). */
export const LOADING_LOOP_MS = 1800;

/**
 * The whole cat as one shape, laid over the pieces once the last one has landed: touching pieces
 * leave hairline seams where their anti-aliased edges meet, the held mark has none.
 */
export const LOADING_SEAL = OCICAT_CAT.map((points) => `M${points}Z`).join("");

const PIECE_CLASSES = [
	styles.piece1,
	styles.piece2,
	styles.piece3,
	styles.piece4,
	styles.piece5,
];

/** An uploaded animation is drawn this much larger than the mark: most carry their own margin. */
export const LOADING_IMAGE_SCALE = 1.6;

export interface LoadingMarkProps {
	size?: number;
	/** Hides it from assistive tech when the surrounding area already says it is busy. */
	decorative?: boolean;
	/** Inside a space: its own loading animation, else the installation's. */
	workspaceId?: string | undefined;
	/**
	 * Shows this image instead of the theme's (a preview of a draft): a path, or null for the cat.
	 * Left out, the theme decides.
	 */
	image?: string | null | undefined;
}

/**
 * The installation's uploaded loading animation, or a space's own inside it (`/brand/<id>`, with
 * the theme version as the boot page writes it, so the browser keeps one copy playing), or null.
 * Until `ocicat.json` arrives, the one `index.html` drew before the JavaScript.
 */
function useLoadingAnimation(workspaceId: string | undefined): string | null {
	const instance = useOcicatJson().data;
	const workspace = useWorkspaceTheme(workspaceId).data;
	const theme =
		workspace && workspace.workspaceId === workspaceId
			? workspace
			: instance?.theme;
	if (!theme) return bootCustomImage();
	return theme.loadingAnimation
		? `${theme.loadingAnimation}?v=${theme.version}`
		: null;
}

/**
 * The loading animation: the tile appears in the accent color, then the cat unfolds on it piece by
 * piece, holds, fades and starts again. Under reduced motion it is the whole mark, gently pulsing.
 * An installation or a space may replace it with an uploaded image (an animated GIF, WebP or PNG),
 * which plays as it is; under reduced motion that one is not played: the still brand mark (the
 * logo, or the cat) pulses in its place.
 */
export function LoadingMark({
	size = 40,
	decorative = false,
	workspaceId,
	image,
}: LoadingMarkProps) {
	const t = useT();
	const fromTheme = useLoadingAnimation(workspaceId);
	const custom = image === undefined ? fromTheme : image;
	const reduced = useReducedMotion();
	// Taking over from the boot mark of index.html: start at the same moment of the loop.
	const [offset] = useState(() => {
		const elapsed = bootMarkElapsed();
		return elapsed !== null && elapsed > LOADING_DELAY_MS
			? Math.round((elapsed - LOADING_DELAY_MS) % LOADING_LOOP_MS)
			: 0;
	});
	const style: CSSProperties & { "--loading-offset"?: string } = {
		color: "var(--accent)",
	};
	if (offset > 0) style["--loading-offset"] = `${-offset}ms`;
	const a11y = decorative
		? ({ "aria-hidden": true } as const)
		: ({ role: "status", "aria-label": t("ui.spinner.label") } as const);
	if (custom) {
		const box = Math.round(size * LOADING_IMAGE_SCALE);
		return (
			<span className={styles.wrap} {...a11y}>
				{reduced ? (
					<span className={styles.still} data-loading-still="">
						<BrandMark
							size={Math.round(size / 1.2)}
							workspaceId={workspaceId}
						/>
					</span>
				) : (
					<img
						className={styles.custom}
						src={custom}
						alt=""
						width={box}
						height={box}
						data-loading-custom=""
					/>
				)}
			</span>
		);
	}
	return (
		<span className={styles.wrap} {...a11y}>
			<svg
				className={styles.mark}
				style={style}
				width={size}
				height={size}
				viewBox="0 0 24 24"
				fill="none"
				aria-hidden="true"
				focusable="false"
			>
				<rect
					className={styles.tile}
					width="24"
					height="24"
					rx="7"
					fill="currentColor"
				/>
				{LOADING_PIECES.map((points, i) => (
					<polygon
						key={points}
						className={`${styles.piece} ${PIECE_CLASSES[i]}`}
						points={points}
						fill="var(--accent-contrast)"
					/>
				))}
				<path
					className={styles.seal}
					d={LOADING_SEAL}
					fill="var(--accent-contrast)"
				/>
			</svg>
		</span>
	);
}
