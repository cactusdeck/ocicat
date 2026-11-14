import { type RefObject, useId } from "react";
import { useT } from "../../i18n";
import { Dialog } from "../../ui";
import { formatKeys } from "../../ui/shortcutKeys";
import styles from "./Shortcuts.module.css";
import {
	SHORTCUTS,
	type Shortcut,
	setShortcutsEnabled,
	useShortcutsEnabled,
} from "./shortcuts";

const SECTIONS = [
	{ id: "global", scopes: ["global"] },
	{ id: "list", scopes: ["list", "board"] },
	{ id: "task", scopes: ["task"] },
] as const;

/** Every shortcut by area, and the switch that turns the single-key ones off (WCAG 2.1.4). */
export default function ShortcutsDialog({
	open,
	onOpenChange,
	returnFocusTo,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	returnFocusTo?: RefObject<HTMLElement | null>;
}) {
	const t = useT();
	const enabled = useShortcutsEnabled();
	const nameId = useId();
	const helpId = useId();
	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			title={t("shortcuts.title")}
			description={t("shortcuts.description")}
			{...(returnFocusTo ? { returnFocusTo } : {})}
		>
			<div className={styles.body}>
				<label className={styles.switch}>
					<input
						type="checkbox"
						role="switch"
						aria-checked={enabled}
						aria-labelledby={nameId}
						aria-describedby={helpId}
						checked={enabled}
						onChange={(e) => setShortcutsEnabled(e.target.checked)}
					/>
					<span className={styles.switchText}>
						<span id={nameId}>{t("shortcuts.switch")}</span>
						<span id={helpId} className={styles.help}>
							{t("shortcuts.switchHelp", { palette: formatKeys("mod+k") })}
						</span>
					</span>
				</label>
				{SECTIONS.map((section) => {
					const rows = SHORTCUTS.filter((s: Shortcut) =>
						(section.scopes as readonly string[]).includes(s.scope),
					);
					return (
						<section key={section.id} className={styles.section}>
							<h3 className={styles.heading}>
								{t(`shortcuts.scope.${section.id}`)}
							</h3>
							<dl className={styles.rows}>
								{rows.map((s) => (
									<div key={s.id} className={styles.row}>
										<dt>{t(s.labelKey)}</dt>
										<dd>
											<kbd className={styles.keys}>{formatKeys(s.keys)}</kbd>
										</dd>
									</div>
								))}
							</dl>
						</section>
					);
				})}
			</div>
		</Dialog>
	);
}
