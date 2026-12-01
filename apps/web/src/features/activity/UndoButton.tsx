import {
	type TaskEventDTO,
	UNDOABLE_EVENT_KINDS,
} from "@cactusdeck/pulso-shared";
import { useEffect, useRef, useState } from "react";
import { type UndoReason, useUndoEvent } from "../../api/undo";
import { type MessageKey, useT } from "../../i18n";
import { Button } from "../../ui";
import styles from "./Activity.module.css";

/**
 * Can an undo ever apply to this line? Changes an agent made, moves GitHub made (the system
 * actor named "GitHub") and changes of a system run (the system actor with a run id, stored as
 * the session), the last two only for a workspace admin, of a kind the server can reverse.
 */
export const isUndoable = (event: TaskEventDTO): boolean =>
	(event.via === "mcp" ||
		(event.via === "system" &&
			(event.clientName === "GitHub" || event.agentSessionId != null))) &&
	!("undoOf" in event.data) &&
	(UNDOABLE_EVENT_KINDS as readonly string[]).includes(event.kind);

type Outcome = "done" | UndoReason | "error";

/**
 * "Deshacer" at the end of a history line made through MCP, by a move GitHub made or by a change of
 * a system run, and what came of it: "Deshecho", or why not ("alguien la cambió después"). The
 * result sits in a status region, so it is announced without moving the focus; when the line leaves
 * the screen the focus stays where it was.
 */
export function UndoButton({
	event,
	workspaceId,
	canUndo,
}: {
	event: TaskEventDTO;
	workspaceId: string | undefined;
	/** Whether this person may try: the one who made the change, or an admin (the server decides the rest). */
	canUndo: boolean;
}) {
	const t = useT();
	const undo = useUndoEvent(workspaceId);
	const [outcome, setOutcome] = useState<Outcome | null>(null);
	const result = useRef<HTMLSpanElement>(null);
	const undone = event.undoneAt != null || outcome === "done";
	const offer = canUndo && isUndoable(event) && !undone;
	// The button that had the focus goes away once undone: the result takes it.
	useEffect(() => {
		if (outcome === "done") result.current?.focus();
	}, [outcome]);
	if (!offer && !undone) return null;

	async function run() {
		setOutcome(null);
		try {
			const result = await undo.mutateAsync(event.id);
			setOutcome(result.undone ? "done" : (result.reason ?? "not_undoable"));
		} catch {
			setOutcome("error");
		}
	}

	const message: MessageKey | null = undone
		? "activity.undo.done"
		: outcome === null
			? null
			: (`activity.undo.${outcome}` as MessageKey);
	return (
		<span className={styles.undo}>
			<span
				ref={result}
				role="status"
				tabIndex={-1}
				className={styles.undoResult}
				data-failed={!undone || undefined}
			>
				{message ? t(message) : null}
			</span>
			{offer ? (
				<Button
					size="sm"
					variant="ghost"
					loading={undo.isPending}
					onClick={() => void run()}
				>
					{t("activity.undo")}
				</Button>
			) : null}
		</span>
	);
}
