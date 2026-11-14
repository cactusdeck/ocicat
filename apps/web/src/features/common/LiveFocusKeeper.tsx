import type { LiveEvent, StatusDTO } from "@cactusdeck/pulso-shared";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { ApiError } from "../../api/client";
import { projectKeys } from "../../api/projects";
import { membersOptions } from "../../api/queries";
import { fetchTaskByRef } from "../../api/tasks";
import { useT } from "../../i18n";
import { useRealtimeEvents } from "../../realtime/RealtimeProvider";
import { useShell } from "../shell/ShellContext";
import { announce } from "./announce";

type TaskEvent = Extract<LiveEvent, { type: "task" }>;
type Control = "row" | "card" | "trigger";
type Translate = ReturnType<typeof useT>;

/** What the person was on in a list or board: enough to find a neighbour once it is gone. */
interface Place {
	taskId: string;
	li: HTMLElement;
	/** Where the row was drawn: a row redrawn in the same parent is "still here". */
	parent: HTMLElement | null;
	/** The section that holds it (a column, a group), for when nothing near it is left. */
	section: string | null;
	control: Control;
	/** Tasks next to it (after, before), looked up when its place is told about. */
	neighbours: string[];
}

const ROW = "li[data-task-id]:not([data-overlay])";
const liOf = (taskId: string) =>
	document.querySelector(
		`li[data-task-id="${CSS.escape(taskId)}"]:not([data-overlay])`,
	) as HTMLElement | null;
const controlIn = (li: HTMLElement, control: Control) => {
	const link = li.querySelector<HTMLElement>("a[data-task-link]");
	if (control === "card" && li.tabIndex >= 0) return li;
	if (control === "trigger")
		return li.querySelector<HTMLElement>("[data-move-trigger]") ?? link;
	return link;
};
const focus = (el: HTMLElement | null) => {
	if (!el) return false;
	el.focus();
	return el === document.activeElement;
};

function placeOf(target: Element): Place | null {
	const li = target.closest<HTMLElement>(ROW);
	const taskId = li?.dataset.taskId;
	if (!li || !taskId) return null;
	const control: Control =
		target === li
			? "card"
			: target.closest("[data-move-trigger]")
				? "trigger"
				: "row";
	const around = (step: "nextElementSibling" | "previousElementSibling") => {
		for (let el = li[step]; el; el = el[step]) {
			const id = (el as HTMLElement).dataset.taskId;
			if (id) return id;
		}
		return null;
	};
	const neighbours = [
		around("nextElementSibling"),
		around("previousElementSibling"),
	];
	return {
		taskId,
		li,
		parent: li.parentElement,
		section: li.closest("section[id]")?.id ?? null,
		control,
		neighbours: neighbours.filter((id): id is string => id !== null),
	};
}

/** The focus is nowhere: the page, or an element that left the page with its row. */
const lost = () => {
	const active = document.activeElement;
	return !active || active === document.body;
};

function statusesOf(qc: QueryClient, ws: string, projectId: string) {
	for (const [, data] of qc.getQueriesData<{
		id: string;
		statuses: StatusDTO[];
	}>({ queryKey: [...projectKeys.all(ws), "detail"] }))
		if (data?.id === projectId) return data.statuses;
	return [];
}

async function whoIs(
	qc: QueryClient,
	ws: string,
	meId: string,
	actorId: string | null,
	t: Translate,
) {
	if (actorId === null) return t("live.someone");
	if (actorId === meId) return t("live.you");
	try {
		const members = await qc.fetchQuery({
			...membersOptions(ws),
			staleTime: 60_000,
		});
		return (
			members.find((m) => m.user.id === actorId)?.user.name ?? t("live.someone")
		);
	} catch {
		// A guest cannot list the members.
		return t("live.someone");
	}
}

/** What to say about a row that is no longer where the person was: where it went, who did it. */
async function describe(
	qc: QueryClient,
	ws: string,
	meId: string,
	event: TaskEvent,
	t: Translate,
) {
	const who = await whoIs(qc, ws, meId, event.actorId, t);
	const { ref } = event;
	if (event.op === "deleted") return t("live.removed", { ref, who });
	try {
		const task = await fetchTaskByRef(ws, event.ref);
		const status = statusesOf(qc, ws, event.projectId).find(
			(s) => s.id === task.statusId,
		);
		return status
			? t("live.movedTo", { ref, status: status.name, who })
			: t("live.left", { ref, who });
	} catch (error) {
		return error instanceof ApiError && error.status === 404
			? t("live.removed", { ref, who })
			: t("live.left", { ref, who });
	}
}

/** Long enough for a slow answer to the refresh that follows an event. */
const WATCH_MS = 10_000;

/**
 * Nothing moves under the person's focus: when the row or card they are on goes away because
 * somebody else changed it (moved to another status, deleted, hidden by the filter), the focus goes
 * to its neighbour (the next one, else the previous one) and the change is said out loud
 * ("PUL-3 se movió a Hecho (Ana)"). A row that is still on screen keeps the focus. Whoever went
 * elsewhere is left alone. Mounted once, under the live connection.
 */
export function LiveFocusKeeper() {
	const qc = useQueryClient();
	const t = useT();
	const { me, workspace } = useShell();
	const place = useRef<Place | null>(null);
	const stop = useRef<(() => void) | null>(null);
	const latest = useRef({ t, ws: workspace?.id ?? "", meId: me.user.id });
	latest.current = { t, ws: workspace?.id ?? "", meId: me.user.id };

	useEffect(() => {
		const onFocus = (event: FocusEvent) => {
			place.current =
				event.target instanceof Element ? placeOf(event.target) : null;
		};
		document.addEventListener("focusin", onFocus);
		return () => {
			document.removeEventListener("focusin", onFocus);
			stop.current?.();
		};
	}, []);

	useRealtimeEvents((event) => {
		if (event.type !== "task" || event.op === "created") return;
		const here = place.current;
		if (!here || here.taskId !== event.taskId || !here.li.isConnected) return;
		if (document.activeElement && !here.li.contains(document.activeElement))
			return;
		// Its neighbours as they are now, before the picture changes.
		const fresh = placeOf(
			(document.activeElement as Element | null) ?? here.li,
		);
		const origin = fresh ?? here;
		stop.current?.();
		const watch = () => {
			// Still on something (the row itself, or the person went elsewhere): nothing to do.
			if (!lost()) return;
			const back = liOf(origin.taskId);
			done();
			if (
				back &&
				origin.parent !== null &&
				back.parentElement === origin.parent
			) {
				// Redrawn in the same place: the focus returns to it, nothing to say.
				focus(controlIn(back, origin.control));
				return;
			}
			const next = origin.neighbours
				.map((id) => liOf(id))
				.find((li) => li && focus(controlIn(li, origin.control)));
			if (!next) {
				const column = origin.section
					? document
							.getElementById(origin.section)
							?.querySelector<HTMLElement>("h2")
					: null;
				const target = column ?? document.getElementById("main");
				if (target) {
					if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
					target.focus();
				}
			}
			const { t: tr, ws, meId } = latest.current;
			void describe(qc, ws, meId, event, tr).then(announce);
		};
		const observer = new MutationObserver(watch);
		// A click or a key press is the person acting: from then on the focus is theirs, whatever changes.
		const person = () => done();
		for (const type of ["pointerdown", "mousedown", "keydown"])
			document.addEventListener(type, person, true);
		const timer = setTimeout(() => done(), WATCH_MS);
		const done = () => {
			observer.disconnect();
			clearTimeout(timer);
			for (const type of ["pointerdown", "mousedown", "keydown"])
				document.removeEventListener(type, person, true);
			if (stop.current === done) stop.current = null;
		};
		stop.current = done;
		observer.observe(document.body, { childList: true, subtree: true });
	});

	return null;
}
