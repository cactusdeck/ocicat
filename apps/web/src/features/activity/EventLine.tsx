import type {
	CustomFieldDTO,
	CycleDTO,
	MilestoneDTO,
	PersonDTO,
	StatusDTO,
	TaskDetailDTO,
	TaskEventDTO,
	TaskLinkDTO,
} from "@cactusdeck/pulso-shared";
import { useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import { ApiError } from "../../api/client";
import { get } from "../../api/queries";
import { taskKeys } from "../../api/tasks";
import { type Locale, type MessageKey, useT } from "../../i18n";
import { LINK_STATE_KEYS, linkName } from "../tasks/DevelopmentSection";
import { formatCalendarDate } from "../tasks/taskDates";
import styles from "./Activity.module.css";
import { formatAbsolute, formatRelative } from "./time";
import { UndoButton } from "./UndoButton";

/** What a history line needs to name things: whatever the page already loaded. */
export interface EventLookups {
	slug: string;
	people: ReadonlyMap<string, PersonDTO>;
	statuses: ReadonlyMap<string, StatusDTO>;
	labels: ReadonlyMap<string, { name: string }>;
	/** The custom fields of the project by id: they name the options a history line mentions. */
	fields?: ReadonlyMap<string, CustomFieldDTO>;
	/** The cycles of the project by id (closed ones too): they name the ones a task went through. */
	cycles?: ReadonlyMap<string, Pick<CycleDTO, "name" | "number">>;
	/** The milestones of the workspace by id (closed ones too); empty for a guest, who never sees the lines. */
	milestones?: ReadonlyMap<string, Pick<MilestoneDTO, "name">>;
	/** The task's links by id: they name the pull request or commit of a `link_state` line. */
	links?: ReadonlyMap<string, TaskLinkDTO>;
}

const str = (value: unknown): string | null =>
	typeof value === "string" ? value : null;

type Vars = Record<string, ReactNode>;

/** A template with `{name}` holes, filled with text or elements (the line stays one sentence in the page). */
function fill(template: string, vars: Vars): ReactNode[] {
	return template.split(/(\{\w+\})/).map((part) => {
		const name = /^\{(\w+)\}$/.exec(part)?.[1];
		if (name !== undefined && name in vars) {
			return <Fragment key={name}>{vars[name]}</Fragment>;
		}
		return part;
	});
}

/** A task named in the history: its reference and title when the viewer can read it, otherwise a neutral chip. */
function TaskMention({ id, slug }: { id: string; slug: string }) {
	const t = useT();
	const task = useQuery({
		queryKey: taskKeys.detail(id),
		queryFn: ({ signal }) =>
			get<TaskDetailDTO>(`/tasks/${encodeURIComponent(id)}`, signal),
		staleTime: 5 * 60_000,
	});
	if (task.data) {
		return (
			<Link to={`/w/${slug}/t/${task.data.ref}`} className={styles.taskLink}>
				<span className={styles.taskRef}>{task.data.ref}</span>{" "}
				{task.data.title}
			</Link>
		);
	}
	if (task.isError) {
		// Only a 404 means "not visible to you"; any other failure is just that: it did not load.
		const notVisible =
			task.error instanceof ApiError && task.error.status === 404;
		return (
			<span className={styles.hiddenTask}>
				{t(notVisible ? "activity.hiddenTask" : "activity.unavailableTask")}
			</span>
		);
	}
	return <span className={styles.hiddenTask}>…</span>;
}

const RELATION_KEYS: Readonly<
	Record<string, readonly [MessageKey, MessageKey]>
> = {
	blocks: ["task.relations.blocks", "task.relations.blockedBy"],
	relates: ["task.relations.relates", "task.relations.relates"],
	duplicates: ["task.relations.duplicates", "task.relations.duplicatedBy"],
};

/** One line of history: who did what, with the names of what changed, how, and when. */
export function EventLine({
	event,
	lookups,
	now,
	locale,
	workspaceId,
	canUndo = false,
}: {
	event: TaskEventDTO;
	lookups: EventLookups;
	now: number;
	locale: Locale;
	/** For "Deshacer": the workspace the history belongs to. */
	workspaceId?: string | undefined;
	/** Whether this person may try to undo it (who made it, or an admin). */
	canUndo?: boolean;
}) {
	const t = useT();
	const { data } = event;
	const gone = t("activity.deleted");
	const person = (id: unknown, none?: MessageKey) => {
		const key = str(id);
		if (key === null) return none ? t(none) : gone;
		return lookups.people.get(key)?.name ?? gone;
	};
	// The name saved with the event wins (it survives renames and deletions); the lookup is for older events.
	const status = (id: unknown, storedName: unknown) => {
		const key = str(id);
		return str(storedName) || (key && lookups.statuses.get(key)?.name) || gone;
	};
	const date = (value: unknown) => {
		const day = str(value);
		return day ? formatCalendarDate(day, locale) : t("activity.noDate");
	};
	// Pulso itself, or the outside source acting through it ("GitHub", an import).
	const person0 =
		event.actorId === null
			? event.via === "system" && event.clientName
				? event.clientName
				: t("activity.system")
			: (lookups.people.get(event.actorId)?.name ?? gone);
	// A change made through MCP says so next to the name: "Ana vía MCP (Claude Code)", then the token.
	const actor =
		event.via === "mcp"
			? event.clientName
				? t("activity.viaMcpClient", {
						actor: person0,
						client: event.clientName,
					})
				: t("activity.viaMcp", { actor: person0 })
			: person0;
	// A custom field's value: a select's option and a person's id are named from what the page loaded.
	const fieldText = (v: unknown) => {
		if (v === null || v === undefined || v === "") return t("activity.noValue");
		const def = lookups.fields?.get(str(data.fieldId) ?? "");
		const kind = def?.kind ?? str(data.kind);
		if (kind === "select")
			return def?.options.find((o) => o.id === v)?.name ?? gone;
		if (kind === "person") return person(v);
		if (kind === "date") return date(v);
		return String(v);
	};
	const task = (id: unknown) => {
		const key = str(id);
		return key ? <TaskMention id={key} slug={lookups.slug} /> : gone;
	};
	const relationType = () => {
		const keys = RELATION_KEYS[str(data.type) ?? ""];
		return keys ? t(keys[data.direction === "incoming" ? 1 : 0]) : "";
	};
	const label = (id: unknown) => {
		const key = str(id);
		return (key && lookups.labels.get(key)?.name) || gone;
	};
	/**
	 * What a link line can name: the task's own link (by `linkId`), else what the event kept.
	 * Older `link_state` lines keep no repository; then the line says "a link".
	 */
	const linkOf = (d: Record<string, unknown>) => {
		const known = lookups.links?.get(str(d.linkId) ?? "");
		const repo = known?.repo ?? str(d.repo);
		const number =
			known?.number ?? (typeof d.number === "number" ? d.number : null);
		const sha = known?.sha ?? str(d.sha);
		const kind: TaskLinkDTO["kind"] | null =
			known?.kind ??
			(d.kind === "pr" || d.kind === "commit"
				? d.kind
				: number !== null
					? "pr"
					: sha
						? "commit"
						: null);
		const name =
			repo && (number !== null || sha)
				? linkName(t, { repo, number, sha })
				: null;
		return { kind, repo, name };
	};
	const linkState = (kind: TaskLinkDTO["kind"] | null, state: unknown) => {
		const s = state === "merged" || state === "closed" ? state : "open";
		return t(LINK_STATE_KEYS[kind ?? "pr"][s]);
	};
	const estimate = (value: unknown) =>
		typeof value === "number" ? String(value) : t("activity.noEstimate");

	const sentence = (key: MessageKey, vars: Vars = {}) =>
		fill(t(key), { actor, ...vars });
	let line: ReactNode[];
	switch (event.kind) {
		case "created":
			line = sentence("activity.created");
			break;
		case "title":
			line = sentence("activity.title.changed", {
				from: str(data.from) ?? "",
				to: str(data.to) ?? "",
			});
			break;
		case "description":
			line = sentence("activity.description");
			break;
		case "status": {
			const source = data.source as { number?: unknown } | undefined;
			// GitHub's move names the pull request: "GitHub movió la tarea a En curso por la PR #12".
			line =
				typeof source?.number === "number"
					? sentence("activity.statusByPr", {
							to: status(data.to, data.toName),
							number: source.number,
						})
					: sentence("activity.status", {
							from: status(data.from, data.fromName),
							to: status(data.to, data.toName),
						});
			break;
		}
		case "priority":
			line = sentence("activity.priority", {
				from: t(`priority.${str(data.from) ?? "none"}` as MessageKey),
				to: t(`priority.${str(data.to) ?? "none"}` as MessageKey),
			});
			break;
		case "estimate":
			line = sentence("activity.estimate", {
				from: estimate(data.from),
				to: estimate(data.to),
			});
			break;
		case "start_date":
			line = sentence("activity.startDate", {
				from: date(data.from),
				to: date(data.to),
			});
			break;
		case "due_date":
			line = sentence("activity.dueDate", {
				from: date(data.from),
				to: date(data.to),
			});
			break;
		case "parent":
			line = sentence("activity.parent", {
				from: data.from ? task(data.from) : t("activity.noParent"),
				to: data.to ? task(data.to) : t("activity.noParent"),
			});
			break;
		case "type":
			line = sentence("activity.type", {
				from: t(`task.type.${str(data.from) ?? "task"}` as MessageKey),
				to: t(`task.type.${str(data.to) ?? "task"}` as MessageKey),
			});
			break;
		case "epic":
			line = sentence("activity.epic", {
				from: data.from ? task(data.from) : t("activity.noEpic"),
				to: data.to ? task(data.to) : t("activity.noEpic"),
			});
			break;
		case "cycle": {
			const from = str(data.from);
			const to = str(data.to);
			const named = (id: string) => {
				const cycle = lookups.cycles?.get(id);
				return cycle
					? (cycle.name ?? t("cycles.default", { number: cycle.number }))
					: gone;
			};
			// The hand-over moves tasks by itself ("Pulso la pasó al Ciclo 4"); a person moves them one by one.
			if (data.carried === true)
				line =
					to === null
						? sentence("activity.cycleCarriedOut", {
								from: from ? named(from) : gone,
							})
						: sentence("activity.cycleCarried", { to: named(to) });
			else if (from === null && to !== null)
				line = sentence("activity.cycleTo", { to: named(to) });
			else if (from !== null && to === null)
				line = sentence("activity.cycleFrom", { from: named(from) });
			else
				line = sentence("activity.cycleChange", {
					from: from ? named(from) : gone,
					to: to ? named(to) : gone,
				});
			break;
		}
		case "milestone": {
			const from = str(data.from);
			const to = str(data.to);
			const named = (id: string) => lookups.milestones?.get(id)?.name ?? gone;
			if (from === null && to !== null)
				line = sentence("activity.milestoneTo", { to: named(to) });
			else if (from !== null && to === null)
				line = sentence("activity.milestoneFrom", { from: named(from) });
			else
				line = sentence("activity.milestoneChange", {
					from: from ? named(from) : gone,
					to: to ? named(to) : gone,
				});
			break;
		}
		case "field":
			line = sentence("activity.field", {
				name: str(data.name) ?? "",
				from: fieldText(data.from),
				to: fieldText(data.to),
			});
			break;
		case "assignee_added":
			line = sentence("activity.assigneeAdded", {
				person: person(data.userId),
			});
			break;
		case "assignee_removed":
			line = sentence("activity.assigneeRemoved", {
				person: person(data.userId),
			});
			break;
		case "primary_assignee":
			line = sentence("activity.primaryAssignee", {
				from: person(data.from, "activity.nobody"),
				to: person(data.to, "activity.nobody"),
			});
			break;
		case "label_added":
			line = sentence("activity.labelAdded", { label: label(data.labelId) });
			break;
		case "label_removed":
			// The history keeps the name, so it reads well after the label is deleted.
			line = sentence("activity.labelRemoved", {
				label: str(data.name) || label(data.labelId),
			});
			break;
		case "relation_added":
			line = sentence("activity.relationAdded", {
				type: relationType(),
				task: task(data.taskId),
			});
			break;
		case "relation_removed":
			line = sentence("activity.relationRemoved", {
				type: relationType(),
				task: task(data.taskId),
			});
			break;
		case "attachment_added":
			line = sentence("activity.attachmentAdded", {
				name: str(data.name) ?? "",
			});
			break;
		case "attachment_removed":
			line = sentence("activity.attachmentRemoved", {
				name: str(data.name) ?? "",
			});
			break;
		case "deleted":
			line = sentence("activity.deletedTask");
			break;
		case "restored":
			line = sentence("activity.restored");
			break;
		// The comment itself is in the timeline; these only attribute it.
		case "comment_added":
		case "comment_removed":
			line = [];
			break;
		case "link_added": {
			const link = linkOf(data);
			line = sentence(
				link.kind === "commit"
					? "activity.linkAdded.commit"
					: "activity.linkAdded.pr",
				{ link: link.name ?? link.repo ?? "", title: str(data.title) ?? "" },
			);
			break;
		}
		case "link_state": {
			const link = linkOf(data);
			const state = linkState(link.kind, data.to);
			line =
				link.name !== null
					? sentence(
							link.kind === "commit"
								? "activity.linkState.commit"
								: "activity.linkState.pr",
							{ link: link.name, state },
						)
					: link.repo
						? sentence("activity.linkState.repo", { repo: link.repo, state })
						: sentence("activity.linkState.unknown", { state });
			break;
		}
	}
	// GitHub linked but had nowhere to move the task: the project has no status of that category.
	const skipped =
		(event.kind === "link_added" || event.kind === "link_state") &&
		data.moveSkipped === "no_status"
			? ` · ${t("activity.linkMoveSkipped", {
					category: t(
						(event.kind === "link_added" ? data.state : data.to) === "merged"
							? "statuses.category.done"
							: "statuses.category.started",
					),
				})}`
			: null;
	const token =
		event.via === "mcp" && event.tokenName
			? ` ${t("activity.tokenName", { token: event.tokenName })}`
			: null;
	return (
		<li className={styles.event} data-activity-id={`event-${event.id}`}>
			<span className={styles.eventDot} aria-hidden="true" />
			<span className={styles.eventLine}>
				{line}
				{skipped}
				{token}
			</span>
			<UndoButton event={event} workspaceId={workspaceId} canUndo={canUndo} />
			<time
				className={styles.time}
				dateTime={new Date(event.createdAt).toISOString()}
				title={formatAbsolute(event.createdAt, locale)}
			>
				{formatRelative(event.createdAt, now, locale)}
			</time>
		</li>
	);
}
