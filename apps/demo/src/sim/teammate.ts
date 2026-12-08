// "Simulate a teammate": the seed's second person shows up on the project,
// moves a card and comments on it, through the same API and live hub a real
// person uses.
import { signInPerson, users } from "@cactusdeck/pulso-core";
import type {
	ProjectDetailDTO,
	StatusDTO,
	TaskPageDTO,
	TaskSummaryDTO,
	Text,
} from "@cactusdeck/pulso-shared";
import { asc, eq } from "drizzle-orm";
import { createCookieJar } from "../cookieJar";
import type { DemoApp, LiveConnection } from "../demoApp";

export type TeammateDone = {
	name: string;
	ref: string;
	title: string;
	status: string;
};

export type TeammateOptions = {
	pause?: (ms: number) => Promise<void>;
};

/** Long enough to be seen arriving before the card moves. */
const ARRIVE_MS = 900;
/** How long the teammate stays on the project. */
const STAY_MS = 90_000;

const COMMENT: Text = {
	es: "ya empecé con esta. ¿La revisas conmigo más tarde?",
	en: "I started on this one. Can you review it with me later today?",
};

export function createTeammate(
	app: DemoApp,
	publicUrl: string,
	options: TeammateOptions = {},
) {
	const pause =
		options.pause ??
		((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	let presence: LiveConnection | null = null;
	let leaving: ReturnType<typeof setTimeout> | undefined;

	const leave = () => {
		clearTimeout(leaving);
		presence?.closed();
		presence = null;
	};

	/** The API as the person of `token`. */
	function client(token: string) {
		const jar = createCookieJar(publicUrl);
		jar.set(app.cookieName, token);
		return async <T>(
			method: string,
			path: string,
			body?: unknown,
		): Promise<T> => {
			const bytes =
				body === undefined
					? undefined
					: (new TextEncoder().encode(JSON.stringify(body))
							.buffer as ArrayBuffer);
			const req = new Request(`${publicUrl}/api/v1${path}`, {
				method,
				headers: { "content-type": "application/json" },
				...(bytes ? { body: bytes } : {}),
			});
			const res = await app.fetch(jar.attach(req, bytes));
			if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`);
			return (await res.json()) as T;
		};
	}

	/** Appears in the project's presence, answering the hub's pings. */
	async function arrive(token: string, workspaceId: string, projectId: string) {
		leave();
		let connection: LiveConnection | null = null;
		connection = await app.openLive(token, {
			send(text) {
				if ((JSON.parse(text) as { kind?: string }).kind === "ping")
					connection?.message(JSON.stringify({ kind: "pong" }));
			},
			close() {},
		});
		if (!connection) return;
		presence = connection;
		connection.message(JSON.stringify({ kind: "watch", workspaceId }));
		connection.message(
			JSON.stringify({ kind: "here", scopes: [{ projectId }] }),
		);
		leaving = setTimeout(leave, STAY_MS);
	}

	return {
		/** Null when there is no task left to move. */
		async act(projectKey: string | null): Promise<TeammateDone | null> {
			const people = await app.ctx.db
				.select({
					id: users.id,
					name: users.name,
					admin: users.isInstanceAdmin,
					locale: users.locale,
				})
				.from(users)
				.where(eq(users.kind, "person"))
				.orderBy(asc(users.createdAt), asc(users.id));
			const owner = people.find((p) => p.admin);
			const mate = people.find((p) => !p.admin);
			if (!owner || !mate) throw new Error("the demo's studio has no teammate");
			const token = await signInPerson(app.ctx, mate.id);
			const api = client(token);
			const me = await api<{
				workspaces: { workspace: { id: string; slug: string } }[];
			}>("GET", "/auth/me");
			const workspace = me.workspaces[0]?.workspace;
			if (!workspace) throw new Error("the demo's teammate has no workspace");
			const list = await api<{ id: string; key: string }[]>(
				"GET",
				`/workspaces/${workspace.slug}/projects`,
			);
			const picked = list.find((p) => p.key === projectKey) ?? list[0];
			if (!picked) throw new Error("the demo has no project");
			const project = await api<ProjectDetailDTO>(
				"GET",
				`/workspaces/${workspace.slug}/projects/${picked.key}`,
			);
			const tasks = (
				await api<TaskPageDTO>("GET", `/projects/${project.id}/tasks?limit=200`)
			).items;
			const next = nextMove(tasks, project.statuses, mate.id);
			if (!next) return null;

			await arrive(token, workspace.id, project.id);
			await pause(ARRIVE_MS);
			await api("POST", `/tasks/${next.task.id}/move`, {
				statusId: next.status.id,
				atStart: true,
			});
			await api("POST", `/tasks/${next.task.id}/comments`, {
				body: `<@${owner.id}> ${COMMENT[owner.locale === "es" ? "es" : "en"]}`,
			});
			return {
				name: mate.name,
				ref: next.task.ref,
				title: next.task.title,
				status: next.status.name,
			};
		},
		close: leave,
	};
}

/** The card a teammate would pick up next: theirs first, from "to do" forward. */
function nextMove(
	tasks: TaskSummaryDTO[],
	statuses: StatusDTO[],
	mateId: string,
): { task: TaskSummaryDTO; status: StatusDTO } | null {
	const steps = [
		["unstarted", "started"],
		["started", "done"],
	] as const;
	for (const [from, to] of steps) {
		const waiting = tasks.filter(
			(t) => statuses.find((s) => s.id === t.statusId)?.category === from,
		);
		const task =
			waiting.find((t) => t.assigneeIds.includes(mateId)) ?? waiting[0];
		const status = statuses.find((s) => s.category === to);
		if (task && status) return { task, status };
	}
	return null;
}
