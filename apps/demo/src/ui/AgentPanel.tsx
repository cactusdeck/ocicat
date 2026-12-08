// The scripted agent: its conversation, and for each call the tool, what it was
// given and what it answered.
import type { ProjectDetailDTO } from "@cactusdeck/pulso-shared";
import { useLocale } from "@cactusdeck/pulso-web/src/i18n";
import { Button } from "@cactusdeck/pulso-web/src/ui";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { scriptBlocker } from "../agent/readiness";
import { type AgentEvent, runAgent } from "../agent/runAgent";
import { SCRIPT_EN } from "../agent/script.en";
import { SCRIPT_ES } from "../agent/script.es";
import { AGENT_PATH } from "../paths";
import type { ToolResult } from "../sim/agentSession";
import { currentWorkspace, getJson, projectKeyIn, send } from "./api";
import { TEXTS } from "./texts";
import { useText } from "./useText";

const PROJECT = "WEB";
const STEP_MS = 700;
/** A result longer than this is cut on screen (the tool answered all of it). */
const SHOWN_CHARS = 600;

type Run = {
	state: "idle" | "running" | "done" | "failed" | "old" | "ran";
	events: AgentEvent[];
};

// Outside the component: closing the panel does not stop or forget the run.
let run: Run = { state: "idle", events: [] };
const listeners = new Set<() => void>();
const update = (next: Run) => {
	run = next;
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

const STATUS = {
	idle: null,
	running: TEXTS.agentRunning,
	done: TEXTS.agentDone,
	failed: TEXTS.failed,
	old: TEXTS.agentOld,
	ran: TEXTS.agentRan,
} as const;

/**
 * Where the panel is a sheet over the lower half, the board's cards are brought
 * above it (its header alone would fill what is left).
 */
function showCards(tries = 60): void {
	if (!matchMedia("(max-width: 899px)").matches) return;
	const card = document.querySelector("section[id^=column-] li[data-task-id]");
	if (card) {
		card.scrollIntoView({ block: "start" });
		// Below the app's own top bar.
		scrollBy(0, -64);
	} else if (tries > 0) setTimeout(() => showCards(tries - 1), 50);
}

/** Shows the website's board, without reloading, so the changes are seen. */
function showBoard(slug: string): void {
	if (
		projectKeyIn(location.pathname) === PROJECT &&
		location.pathname.endsWith("/board")
	)
		return;
	history.pushState(null, "", `/w/${slug}/p/${PROJECT}/board`);
	dispatchEvent(new PopStateEvent("popstate"));
}

async function start(locale: "es" | "en"): Promise<void> {
	update({ state: "running", events: [] });
	try {
		const workspace = await currentWorkspace();
		const project = await getJson<ProjectDetailDTO>(
			`/api/v1/workspaces/${workspace.slug}/projects/${PROJECT}`,
		);
		const blocked = await scriptBlocker(getJson, project.id, [
			SCRIPT_EN,
			SCRIPT_ES,
		]);
		if (blocked) {
			update({ state: blocked, events: [] });
			return;
		}
		const started = project.statuses.find((s) => s.category === "started");
		showBoard(workspace.slug);
		showCards();
		const id = crypto.randomUUID();
		await runAgent(
			locale === "es" ? SCRIPT_ES : SCRIPT_EN,
			{
				call: (tool, args) =>
					send<ToolResult>("POST", AGENT_PATH, { tool, args, run: id }),
			},
			{
				vars: { started: started?.name ?? "" },
				onEvent: (event) => update({ ...run, events: [...run.events, event] }),
				pause: () => new Promise((resolve) => setTimeout(resolve, STEP_MS)),
			},
		);
		update({ ...run, state: "done" });
	} catch (err) {
		console.warn("[demo] the script stopped", err);
		update({ ...run, state: "failed" });
	}
}

const compact = (result: string) =>
	result.length > SHOWN_CHARS ? `${result.slice(0, SHOWN_CHARS)}…` : result;

export function AgentPanel() {
	const text = useText();
	const { locale } = useLocale();
	const { state, events } = useSyncExternalStore(subscribe, () => run);
	const status = STATUS[state];
	const transcript = useRef<HTMLOListElement>(null);
	// The newest line stays in sight while the script runs.
	useEffect(() => {
		if (events.length > 0)
			transcript.current?.lastElementChild?.scrollIntoView({
				block: "nearest",
			});
	}, [events.length]);
	return (
		<>
			<p className="demo-muted">{text(TEXTS.agentIntro)}</p>
			{state === "done" ? (
				<p className="demo-label">{text(TEXTS.agentRan)}</p>
			) : (
				<Button
					variant="primary"
					size="sm"
					loading={state === "running"}
					onClick={() => void start(locale)}
				>
					{text(TEXTS.agentRun)}
				</Button>
			)}
			<ol className="demo-chat" aria-live="polite" ref={transcript}>
				{events.map((event, i) =>
					event.kind === "call" ? (
						// biome-ignore lint/suspicious/noArrayIndexKey: the transcript only grows
						<li key={i} className="demo-call" data-ok={event.ok}>
							<strong>
								{text(TEXTS.tool)}: <code>{event.tool}</code>
							</strong>
							<details>
								<summary>{text(TEXTS.args)}</summary>
								<pre>{JSON.stringify(event.args, null, 1)}</pre>
							</details>
							<details>
								<summary>{text(TEXTS.result)}</summary>
								<pre>{compact(event.result)}</pre>
							</details>
						</li>
					) : (
						// biome-ignore lint/suspicious/noArrayIndexKey: the transcript only grows
						<li key={i} className="demo-message" data-from={event.kind}>
							<strong>
								{text(event.kind === "person" ? TEXTS.person : TEXTS.assistant)}
							</strong>
							<p>{event.text}</p>
						</li>
					),
				)}
			</ol>
			<p role="status">{status ? text(status) : ""}</p>
		</>
	);
}
