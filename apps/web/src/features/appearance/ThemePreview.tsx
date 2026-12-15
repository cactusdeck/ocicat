import {
	PRIORITIES,
	type PrioritiesAppearance,
	resolveTheme,
	type ThemeMode,
	themeVars,
} from "@ocicat/shared";
import { type CSSProperties, useId, useMemo } from "react";
import { useT } from "../../i18n";
import { OCICAT_CAT } from "../../ui/BrandMark";
import { PRIORITY_ICON_COMPONENTS } from "../../ui/icons";
import styles from "./Appearance.module.css";

const MODES = ["light", "dark"] as const;

export interface ThemePreviewProps {
	/** A valid `#rrggbb`: the form keeps the last one that was. */
	accent: string;
	/** Whether the neutrals take the accent's hue (the form's effective choice). */
	tint?: boolean;
	name: string;
	/** `/brand/<id>` paths (or null for the Ocicat tile). */
	logo: { light: string | null; dark: string | null };
	priorities: PrioritiesAppearance;
}

/**
 * The installation (or a space) in light and dark, side by side, painted from the draft: the color
 * engine runs here in the browser and each pane carries its own variables, so nothing outside it moves.
 * Decorative (the panes are hidden from assistive technology); what the engine changed is said in text.
 */
export function ThemePreview({
	accent,
	tint = true,
	name,
	logo,
	priorities,
}: ThemePreviewProps) {
	const t = useT();
	const headingId = useId();
	const theme = useMemo(() => resolveTheme(accent, { tint }), [accent, tint]);
	const adjusted = MODES.filter((mode) => theme.adjusted[mode]);
	return (
		<section className={styles.preview} aria-labelledby={headingId}>
			<h3 id={headingId} className={styles.previewTitle}>
				{t("appearance.preview")}
			</h3>
			<div className={styles.panes} aria-hidden="true">
				{MODES.map((mode) => (
					<Pane
						key={mode}
						mode={mode}
						vars={themeVars(theme.colors[mode])}
						name={name}
						logo={mode === "dark" ? (logo.dark ?? logo.light) : logo.light}
						priorities={priorities}
					/>
				))}
			</div>
			<div role="status">
				{adjusted.length > 0 ? (
					<div className={styles.adjusted}>
						<p className={styles.adjustedText}>
							{t(
								adjusted.length === 2
									? "appearance.adjusted.both"
									: `appearance.adjusted.${adjusted[0] ?? "light"}`,
							)}
						</p>
						<ul className={styles.samples}>
							<Sample
								label={t("appearance.adjusted.chosen", { hex: accent })}
								color={accent}
							/>
							{adjusted.map((mode) => (
								<Sample
									key={mode}
									label={`${t("appearance.adjusted.fixed", {
										hex: theme.colors[mode].accent,
									})} (${t(`appearance.preview.${mode}`)})`}
									color={theme.colors[mode].accent}
								/>
							))}
						</ul>
					</div>
				) : null}
			</div>
		</section>
	);
}

function Sample({ label, color }: { label: string; color: string }) {
	return (
		<li className={styles.sample}>
			<span
				className={styles.swatch}
				style={{ background: color }}
				aria-hidden="true"
			/>
			{label}
		</li>
	);
}

function Pane({
	mode,
	vars,
	name,
	logo,
	priorities,
}: {
	mode: ThemeMode;
	vars: [string, string][];
	name: string;
	logo: string | null;
	priorities: PrioritiesAppearance;
}) {
	const t = useT();
	return (
		<div
			className={styles.pane}
			data-preview={mode}
			style={Object.fromEntries(vars) as CSSProperties}
		>
			<p className={styles.paneMode}>{t(`appearance.preview.${mode}`)}</p>
			<div className={styles.bar}>
				{logo ? (
					<img className={styles.barLogo} src={logo} alt="" />
				) : (
					<svg
						aria-hidden="true"
						width="18"
						height="18"
						viewBox="0 0 24 24"
						fill="none"
						focusable="false"
					>
						<rect width="24" height="24" rx="7" fill="var(--accent)" />
						{OCICAT_CAT.map((points) => (
							<polygon
								key={points}
								points={points}
								fill="var(--accent-contrast)"
							/>
						))}
					</svg>
				)}
				<span className={styles.barName}>{name}</span>
			</div>
			<div className={styles.paneBody}>
				<div className={styles.selected}>
					{t("appearance.preview.selected")}
				</div>
				<div className={styles.actions}>
					<span className={styles.primary}>
						{t("appearance.preview.primary")}
					</span>
					<span className={styles.link}>{t("appearance.preview.link")}</span>
				</div>
				<div className={styles.card}>
					<div className={styles.chips}>
						<span
							className={styles.chip}
							style={
								{
									"--c": "var(--color-green)",
									"--c-soft": "var(--color-green-soft)",
								} as CSSProperties
							}
						>
							{t("appearance.preview.project")}
						</span>
						<span
							className={styles.chip}
							style={
								{
									"--c": "var(--color-violet)",
									"--c-soft": "var(--color-violet-soft)",
								} as CSSProperties
							}
						>
							{t("appearance.preview.label")}
						</span>
					</div>
					<p className={styles.cardTitle}>{t("appearance.preview.task")}</p>
					<div className={styles.priorities}>
						{PRIORITIES.map((p) => {
							const Glyph = PRIORITY_ICON_COMPONENTS[priorities[p].icon];
							const color = priorities[p].color;
							return (
								<span
									key={p}
									className={styles.priority}
									style={{
										color: color ? `var(--color-${color})` : "var(--text-2)",
									}}
								>
									<Glyph size={16} />
								</span>
							);
						})}
					</div>
				</div>
			</div>
		</div>
	);
}
