import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { announce } from "../common/announce";
import { Notice } from "../common/Notice";
import { type DraftField, reportDraft } from "./drafts";
import styles from "./TaskDetail.module.css";

/**
 * What the editors of a task need to know about changes made behind their back. The draft is never
 * touched: this only says that the task moved on (`changed`) and lets the person look at it.
 */
export interface DraftGuard {
	/** Someone else (or another tab) changed the task since the first editor opened. */
	changed: boolean;
	/** An editor opened: from now on a newer `updatedAt` than this one is somebody else's. */
	begin(): void;
	/** An editor closed. */
	end(): void;
	/** The text an editor holds now (null once saved or cancelled), kept in case the task is deleted. */
	report(field: DraftField, text: string | null): void;
}

/**
 * Tracks the `updatedAt` the task had when the first editor opened; what this tab saved itself
 * (`saved`) is not "somebody else's". The same person in another tab counts as somebody else.
 */
export function useDraftGuard(updatedAt: number, taskId: string) {
	const base = useRef<number | null>(null);
	const open = useRef(0);
	const own = useRef(0);
	const latest = useRef(updatedAt);
	latest.current = updatedAt;
	const begin = useCallback(() => {
		if (open.current++ === 0) {
			base.current = latest.current;
			own.current = 0;
		}
	}, []);
	const end = useCallback(() => {
		if (--open.current <= 0) {
			open.current = 0;
			base.current = null;
		}
	}, []);
	const saved = useCallback((at: number) => {
		own.current = Math.max(own.current, at);
	}, []);
	const report = useCallback(
		(field: DraftField, text: string | null) =>
			reportDraft(taskId, field, text),
		[taskId],
	);
	const guard: DraftGuard = {
		report,
		changed:
			base.current !== null && updatedAt > Math.max(base.current, own.current),
		begin,
		end,
	};
	return { guard, saved };
}

/** Tells an editor that the task changed while it was open, and shows what is there now on request. */
export function DraftChanged({ current }: { current: string }) {
	const t = useT();
	const regionId = useId();
	const [open, setOpen] = useState(false);
	useEffect(() => announce(t("live.changed")), [t]);
	return (
		<div className={styles.changed}>
			<Notice>
				<span>{t("live.changed")}</span>
				<span aria-hidden="true" className={styles.dot} />
				<Button
					size="sm"
					variant="ghost"
					aria-expanded={open}
					aria-controls={open ? regionId : undefined}
					onClick={() => setOpen((v) => !v)}
				>
					{open ? t("live.hideChanges") : t("live.seeChanges")}
				</Button>
			</Notice>
			{open ? (
				<fieldset id={regionId} className={styles.currentGroup}>
					<legend className={styles.srOnly}>{t("live.currentVersion")}</legend>
					<pre className={styles.currentVersion}>
						{current === "" ? t("live.currentEmpty") : current}
					</pre>
				</fieldset>
			) : null}
		</div>
	);
}
