import { TaskLinkDTO } from "@cactusdeck/pulso-shared";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	integrationDeliveries,
	notifications,
	projectKeys,
	statuses,
	taskEvents,
	taskLinks,
	tasks,
	webhookEventDeliveries,
} from "../db/schema";
import {
	expectDefined,
	seedProject,
	seedTask,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { rejection, setupTasks } from "../testing/taskFixtures";
import {
	createGithubIntegration,
	deleteGithubIntegration,
	githubSecretFor,
	handleGithubEvent,
	listGithubIntegrations,
	rotateGithubSecret,
	updateGithubIntegration,
} from "./githubEvents";
import { purgeExpired } from "./maintenance";
import { getTaskById } from "./taskReads";
import { createTask, moveTask } from "./tasks";
import { undoEvent } from "./undo";
import { createWebhook } from "./webhooks";

const session = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
	sessionId: "sess",
});

const tokenActor = (userId: string, workspaceId: string): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	token: {
		id: "tok-1",
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: "Claude",
		name: "laptop",
	},
});

type PrOver = {
	action?: string;
	number?: number;
	title?: string;
	body?: string | null;
	branch?: string;
	draft?: boolean;
	merged?: boolean;
	state?: "open" | "closed";
	repo?: string;
};

const pr = (o: PrOver = {}) => {
	const repo = o.repo ?? "acme/web";
	const number = o.number ?? 12;
	return {
		action: o.action ?? "opened",
		number,
		pull_request: {
			number,
			title: o.title ?? "PUL-1 fix the login",
			body: o.body ?? null,
			html_url: `https://github.com/${repo}/pull/${number}`,
			state: o.state ?? "open",
			draft: o.draft ?? false,
			merged: o.merged ?? false,
			user: { login: "octo" },
			head: { ref: o.branch ?? "main" },
		},
		repository: { full_name: repo },
	};
};

const push = (commits: { id: string; message: string }[], branch = "main") => ({
	ref: `refs/heads/${branch}`,
	repository: { full_name: "acme/web", default_branch: "main" },
	commits: commits.map((c) => ({
		...c,
		url: `https://github.com/acme/web/commit/${c.id}`,
		author: { name: "Octo Cat", username: "octo" },
	})),
});

const sha = (n: number) => String(n).repeat(40).slice(0, 40);

async function world() {
	const w = await setupTasks();
	const admin = session(w.ana.id);
	const made = await createGithubIntegration(w.ctx, admin, w.ws.id, {
		label: "acme/web",
	});
	const id = made.integration.id;
	let n = 0;
	const send = (event: "pull_request" | "push" | "ping", payload: unknown) =>
		handleGithubEvent(w.ctx, id, event, `delivery-${++n}`, payload);
	const task = async (title = "Tarea", by = admin) =>
		createTask(w.ctx, by, { projectId: w.project.id, title });
	const statusOf = async (taskId: string) => {
		const [row] = await w.ctx.db
			.select({ name: statuses.name })
			.from(tasks)
			.innerJoin(statuses, eq(statuses.id, tasks.statusId))
			.where(eq(tasks.id, taskId));
		return row?.name;
	};
	const links = (taskId: string) =>
		w.ctx.db
			.select()
			.from(taskLinks)
			.where(eq(taskLinks.taskId, taskId))
			.orderBy(asc(taskLinks.createdAt), asc(taskLinks.id));
	const events = (taskId: string, kind?: string) =>
		w.ctx.db
			.select()
			.from(taskEvents)
			.where(
				kind
					? and(eq(taskEvents.taskId, taskId), eq(taskEvents.kind, kind))
					: eq(taskEvents.taskId, taskId),
			)
			.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id));
	return { ...w, admin, made, id, send, task, statusOf, links, events };
}

describe("GitHub integrations: management", () => {
	it("an admin connects a repository: the secret shows once, the events address is the public one", async () => {
		const w = await world();
		expect(w.made.secret).toMatch(/^whsec_[A-Za-z0-9]{40}$/);
		expect(w.made.integration).toMatchObject({
			kind: "github",
			workspaceId: w.ws.id,
			label: "acme/web",
			eventsUrl: `https://pulso.test/api/v1/integrations/github/${w.id}/events`,
			moveOnOpen: true,
			moveOnMerge: true,
			lastEventAt: null,
		});
		const listed = await listGithubIntegrations(w.ctx, w.admin, w.ws.slug);
		expect(listed).toEqual([w.made.integration]);
		expect(JSON.stringify(listed)).not.toContain(w.made.secret);

		const changed = await updateGithubIntegration(w.ctx, w.admin, w.id, {
			moveOnOpen: false,
			label: "acme/api",
		});
		expect(changed).toMatchObject({
			moveOnOpen: false,
			moveOnMerge: true,
			label: "acme/api",
		});

		const stored = expectDefined(await githubSecretFor(w.ctx, w.id));
		expect(stored.workspaceId).toBe(w.ws.id);
		expect(stored.secretEnc).not.toContain(w.made.secret);
		expect(await w.ctx.secrets.decrypt(stored.secretEnc)).toBe(w.made.secret);

		const rotated = await rotateGithubSecret(w.ctx, w.admin, w.id);
		expect(rotated.secret).toMatch(/^whsec_/);
		expect(rotated.secret).not.toBe(w.made.secret);
		const after = expectDefined(await githubSecretFor(w.ctx, w.id));
		expect(await w.ctx.secrets.decrypt(after.secretEnc)).toBe(rotated.secret);

		await deleteGithubIntegration(w.ctx, w.admin, w.id);
		expect(await listGithubIntegrations(w.ctx, w.admin, w.ws.id)).toEqual([]);
		expect(await githubSecretFor(w.ctx, w.id)).toBeNull();
		expect(
			(await rejection(deleteGithubIntegration(w.ctx, w.admin, w.id)))?.code,
		).toBe("not_found");
	});

	it("a member is refused, an outsider learns nothing, a token never manages", async () => {
		const w = await world();
		const bob = session(w.bob.id);
		const outsider = session((await seedUser(w.ctx, { name: "Zoe" })).id);
		const token = tokenActor(w.ana.id, w.ws.id);
		const calls = (who: Actor) => [
			listGithubIntegrations(w.ctx, who, w.ws.id),
			createGithubIntegration(w.ctx, who, w.ws.id, { label: "x" }),
			updateGithubIntegration(w.ctx, who, w.id, { moveOnOpen: false }),
			rotateGithubSecret(w.ctx, who, w.id),
			deleteGithubIntegration(w.ctx, who, w.id),
		];
		// The calls start at once: each one's rejection is caught as it starts
		// (awaited one by one, a later one could reject before anyone listened).
		const codes = async (who: Actor) =>
			(await Promise.all(calls(who).map((p) => rejection(p)))).map(
				(e) => e?.code,
			);
		for (const code of await codes(bob)) expect(code).toBe("forbidden");
		for (const code of await codes(outsider)) expect(code).toBe("not_found");
		for (const code of await codes(token)) expect(code).toBe("forbidden");
	});

	it("a label is required; an unknown integration is not found to the hook", async () => {
		const w = await world();
		expect(
			(
				await rejection(
					createGithubIntegration(w.ctx, w.admin, w.ws.id, { label: " " }),
				)
			)?.code,
		).toBe("validation");
		expect(await githubSecretFor(w.ctx, "nope")).toBeNull();
		expect(
			(
				await rejection(
					handleGithubEvent(w.ctx, "nope", "pull_request", "d1", pr()),
				)
			)?.code,
		).toBe("not_found");
	});
});

describe("GitHub pull requests", () => {
	it("an opened pull request links the task and starts it, as GitHub", async () => {
		const w = await world();
		const t = await w.task();
		expect(await w.statusOf(t.id)).toBe("Por hacer");
		expect(await w.send("pull_request", pr())).toEqual({ linked: 1, moved: 1 });
		expect(await w.statusOf(t.id)).toBe("En curso");
		const [link] = await w.links(t.id);
		expect(link).toMatchObject({
			provider: "github",
			kind: "pr",
			externalId: "pr:acme/web#12",
			repo: "acme/web",
			number: 12,
			sha: null,
			title: "PUL-1 fix the login",
			state: "open",
			author: "octo",
			url: "https://github.com/acme/web/pull/12",
		});
		const [status] = await w.events(t.id, "status");
		expect(status).toMatchObject({
			actorId: null,
			via: "system",
			clientName: "GitHub",
		});
		expect(JSON.parse(status?.data ?? "{}")).toMatchObject({
			fromName: "Por hacer",
			toName: "En curso",
			source: { provider: "github", kind: "pr", repo: "acme/web", number: 12 },
		});
		const [added] = await w.events(t.id, "link_added");
		expect(added).toMatchObject({ via: "system", clientName: "GitHub" });
		expect(JSON.parse(added?.data ?? "{}")).toEqual({
			linkId: link?.id,
			kind: "pr",
			repo: "acme/web",
			number: 12,
			sha: null,
			title: "PUL-1 fix the login",
			state: "open",
		});
		const detail = await getTaskById(w.ctx, w.admin, t.id);
		expect(detail.links).toHaveLength(1);
		TaskLinkDTO.parse(detail.links[0]);
		expect(detail.links[0]).toMatchObject({
			kind: "pr",
			number: 12,
			state: "open",
			author: "octo",
		});
		const [integration] = await listGithubIntegrations(w.ctx, w.admin, w.ws.id);
		expect(integration?.lastEventAt).toBe(w.ctx.now());
	});

	it("each linked task is announced live once the change commits", async () => {
		const w = await world();
		const t = await w.task();
		w.ctx.published.length = 0;
		await w.send("pull_request", pr());
		const ops = w.ctx.published
			.map((p) => p.event)
			.filter((e) => e.type === "task" && e.taskId === t.id)
			.map((e) => (e.type === "task" ? e.op : null));
		expect(ops).toContain("updated");
		expect(ops).toContain("moved");
	});

	it("a draft only links; ready for review starts it; reopened and edited never move", async () => {
		const w = await world();
		const t = await w.task();
		expect(await w.send("pull_request", pr({ draft: true }))).toEqual({
			linked: 1,
			moved: 0,
		});
		expect(await w.statusOf(t.id)).toBe("Por hacer");
		expect(
			await w.send("pull_request", pr({ action: "edited", draft: true })),
		).toEqual({ linked: 0, moved: 0 });
		expect(
			await w.send(
				"pull_request",
				pr({ action: "ready_for_review", draft: false }),
			),
		).toEqual({ linked: 0, moved: 1 });
		expect(await w.statusOf(t.id)).toBe("En curso");

		const u = await w.task("Another");
		expect(
			await w.send(
				"pull_request",
				pr({ action: "reopened", number: 40, title: "PUL-2" }),
			),
		).toEqual({ linked: 1, moved: 0 });
		expect(await w.statusOf(u.id)).toBe("Por hacer");
	});

	it("merged finishes the task and tells its followers; closed unmerged only marks the link", async () => {
		const w = await world();
		const bob = session(w.bob.id);
		const t = await w.task("From Bob", bob);
		await w.send("pull_request", pr());
		expect(
			await w.send(
				"pull_request",
				pr({ action: "closed", state: "closed", merged: true }),
			),
		).toEqual({ linked: 0, moved: 1 });
		expect(await w.statusOf(t.id)).toBe("Hecho");
		const [link] = await w.links(t.id);
		expect(link?.state).toBe("merged");
		const [state] = await w.events(t.id, "link_state");
		expect(JSON.parse(state?.data ?? "{}")).toEqual({
			linkId: link?.id,
			kind: "pr",
			repo: "acme/web",
			number: 12,
			sha: null,
			from: "open",
			to: "merged",
		});
		const notices = await w.ctx.db
			.select()
			.from(notifications)
			.where(eq(notifications.taskId, t.id));
		expect(notices.map((n) => [n.userId, n.kind, n.actorId])).toContainEqual([
			w.bob.id,
			"status",
			null,
		]);

		const u = await w.task("Closed one");
		await w.send("pull_request", pr({ number: 13, title: "PUL-2" }));
		expect(
			await w.send(
				"pull_request",
				pr({ number: 13, title: "PUL-2", action: "closed", state: "closed" }),
			),
		).toEqual({ linked: 0, moved: 0 });
		expect(await w.statusOf(u.id)).toBe("En curso");
		expect((await w.links(u.id))[0]?.state).toBe("closed");
		expect(
			await w.send(
				"pull_request",
				pr({ number: 13, title: "PUL-2", action: "reopened" }),
			),
		).toEqual({ linked: 0, moved: 0 });
		expect((await w.links(u.id))[0]?.state).toBe("open");
	});

	it("never moves a task already done or canceled, nor back from started", async () => {
		const w = await world();
		const done = await w.task("Done one");
		await moveTask(w.ctx, w.admin, done.id, { statusId: w.status("Hecho").id });
		const canceled = await w.task("Canceled one");
		await moveTask(w.ctx, w.admin, canceled.id, {
			statusId: w.status("Cancelado").id,
		});
		const review = await w.task("En revisión");
		await moveTask(w.ctx, w.admin, review.id, {
			statusId: w.status("En revisión").id,
		});
		const title = "PUL-1 PUL-2 PUL-3";
		expect(await w.send("pull_request", pr({ title }))).toEqual({
			linked: 3,
			moved: 0,
		});
		expect(await w.statusOf(review.id)).toBe("En revisión");
		expect(
			await w.send(
				"pull_request",
				pr({ title, action: "closed", state: "closed", merged: true }),
			),
		).toEqual({ linked: 0, moved: 1 });
		expect(await w.statusOf(done.id)).toBe("Hecho");
		expect(await w.statusOf(canceled.id)).toBe("Cancelado");
		expect(await w.statusOf(review.id)).toBe("Hecho");
	});

	it("with the moves turned off it only links", async () => {
		const w = await world();
		await updateGithubIntegration(w.ctx, w.admin, w.id, {
			moveOnOpen: false,
			moveOnMerge: false,
		});
		const t = await w.task();
		expect(await w.send("pull_request", pr())).toEqual({ linked: 1, moved: 0 });
		expect(
			await w.send(
				"pull_request",
				pr({ action: "closed", state: "closed", merged: true }),
			),
		).toEqual({ linked: 0, moved: 0 });
		expect(await w.statusOf(t.id)).toBe("Por hacer");
		expect((await w.links(t.id))[0]?.state).toBe("merged");
	});

	it("a project without a started status keeps the task where it is and says so in the history", async () => {
		const w = await world();
		const t = await w.task();
		await w.ctx.db
			.delete(statuses)
			.where(
				and(
					eq(statuses.projectId, w.project.id),
					eq(statuses.category, "started"),
				),
			);
		expect(await w.send("pull_request", pr())).toEqual({ linked: 1, moved: 0 });
		expect(await w.statusOf(t.id)).toBe("Por hacer");
		const [added] = await w.events(t.id, "link_added");
		expect(JSON.parse(added?.data ?? "{}")).toMatchObject({
			moveSkipped: "no_status",
		});
	});

	it("three tasks in one pull request, each once; the same delivery twice has one effect", async () => {
		const w = await world();
		const a = await w.task("A");
		const b = await w.task("B");
		const c = await w.task("C");
		const payload = pr({
			title: "PUL-1",
			body: "Also PUL-2 and PUL-1 once more",
			branch: "feat/pul-3-something",
		});
		expect(
			await handleGithubEvent(w.ctx, w.id, "pull_request", "same", payload),
		).toEqual({ linked: 3, moved: 3 });
		expect(
			await handleGithubEvent(w.ctx, w.id, "pull_request", "same", payload),
		).toEqual({ linked: 0, moved: 0 });
		for (const t of [a, b, c]) {
			expect(await w.links(t.id)).toHaveLength(1);
			expect(await w.events(t.id, "status")).toHaveLength(1);
		}
		expect(await w.ctx.db.select().from(integrationDeliveries)).toHaveLength(1);
	});

	it("an edit that drops the reference keeps the link, but only the tasks the pull request still names move", async () => {
		const w = await world();
		const t = await w.task();
		await w.send("pull_request", pr());
		expect(
			await w.send(
				"pull_request",
				pr({ action: "edited", title: "Something else" }),
			),
		).toEqual({ linked: 0, moved: 0 });
		expect(await w.links(t.id)).toHaveLength(1);
		const u = await w.task("Nombrada");
		expect(
			await w.send(
				"pull_request",
				pr({
					title: "PUL-2 something else",
					action: "closed",
					state: "closed",
					merged: true,
				}),
			),
		).toEqual({ linked: 1, moved: 1 });
		expect((await w.links(t.id))[0]?.state).toBe("merged");
		expect(await w.statusOf(t.id)).toBe("En curso");
		expect(await w.events(t.id, "status")).toHaveLength(1);
		expect(await w.statusOf(u.id)).toBe("Hecho");
	});

	it("references to another workspace, an archived project or a missing task are ignored; older keys count", async () => {
		const w = await world();
		const t = await w.task();
		const other = await seedWorkspace(w.ctx);
		const ext = await seedProject(w.ctx, { workspaceId: other.id, key: "EXT" });
		const extTask = await seedTask(w.ctx, {
			projectId: ext.project.id,
			statusId: expectDefined(ext.statuses[0]).id,
		});
		const arc = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "ARC",
			archivedAt: w.ctx.now(),
		});
		const arcTask = await seedTask(w.ctx, {
			projectId: arc.project.id,
			statusId: expectDefined(arc.statuses[0]).id,
		});
		expect(
			await w.send("pull_request", pr({ title: "EXT-1 ARC-1 PUL-99" })),
		).toEqual({ linked: 0, moved: 0 });
		expect(await w.links(extTask.id)).toHaveLength(0);
		expect(await w.links(arcTask.id)).toHaveLength(0);

		await w.ctx.db.insert(projectKeys).values({
			workspaceId: w.ws.id,
			key: "OLD",
			projectId: w.project.id,
			createdAt: w.ctx.now(),
		});
		expect(
			await w.send("pull_request", pr({ number: 5, title: "OLD-1 old" })),
		).toEqual({ linked: 1, moved: 1 });
		expect(await w.links(t.id)).toHaveLength(1);
	});

	it("a new link or a link that changes state is a task.updated naming links", async () => {
		const w = await world();
		await updateGithubIntegration(w.ctx, w.admin, w.id, {
			moveOnOpen: false,
			moveOnMerge: false,
		});
		await createWebhook(w.ctx, w.admin, w.ws.id, {
			url: "https://hooks.example.com/pulso",
			events: ["task.updated", "task.status_changed"],
		});
		const t = await w.task();
		const rows = () =>
			w.ctx.db
				.select()
				.from(webhookEventDeliveries)
				.where(eq(webhookEventDeliveries.taskId, t.id))
				.orderBy(
					asc(webhookEventDeliveries.createdAt),
					asc(webhookEventDeliveries.id),
				);
		await w.send("pull_request", pr());
		await w.send("pull_request", pr({ action: "edited" }));
		await w.send(
			"pull_request",
			pr({ action: "closed", state: "closed", merged: true }),
		);
		expect(
			(await rows()).map((r) => [r.event, JSON.parse(r.changes ?? "null")]),
		).toEqual([
			["task.updated", ["links"]],
			["task.updated", ["links"]],
		]);
	});

	it("the move goes out to the workspace webhooks like any status change", async () => {
		const w = await world();
		await createWebhook(w.ctx, w.admin, w.ws.id, {
			url: "https://hooks.example.com/pulso",
			events: ["task.status_changed", "task.updated"],
		});
		const t = await w.task();
		await w.send("pull_request", pr());
		const rows = await w.ctx.db
			.select()
			.from(webhookEventDeliveries)
			.where(eq(webhookEventDeliveries.taskId, t.id));
		expect(rows.map((r) => r.event).sort()).toEqual([
			"task.status_changed",
			"task.updated",
		]);
		expect(rows.every((r) => r.actorId === null)).toBe(true);
	});

	it("a workspace admin undoes GitHub's move from the web; a member may not; a token cannot", async () => {
		const w = await world();
		const t = await w.task();
		await w.send("pull_request", pr());
		const [status] = await w.events(t.id, "status");
		const id = expectDefined(status).id;
		expect(await undoEvent(w.ctx, session(w.bob.id), id)).toEqual({
			undone: false,
			reason: "forbidden",
		});
		expect(await undoEvent(w.ctx, tokenActor(w.ana.id, w.ws.id), id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		expect(await undoEvent(w.ctx, w.admin, id)).toEqual({ undone: true });
		expect(await w.statusOf(t.id)).toBe("Por hacer");
		const [added] = await w.events(t.id, "link_added");
		expect(
			await undoEvent(w.ctx, w.admin, expectDefined(added).id),
		).toMatchObject({ undone: false, reason: "not_undoable" });
	});

	it("a payload GitHub would never send is refused, and changes nothing", async () => {
		const w = await world();
		const t = await w.task();
		expect(
			(await rejection(w.send("pull_request", { action: "opened" })))?.code,
		).toBe("validation");
		expect(await w.links(t.id)).toHaveLength(0);
		expect(await w.ctx.db.select().from(integrationDeliveries)).toHaveLength(0);
	});
});

describe("GitHub pushes and pings", () => {
	it("commits link without moving; on the default branch they count as merged", async () => {
		const w = await world();
		const t = await w.task();
		const commits = [
			{ id: sha(1), message: "PUL-1 first step\n\nLong details" },
			{ id: sha(2), message: "unrelated" },
		];
		expect(await w.send("push", push(commits, "feat/x"))).toEqual({
			linked: 1,
			moved: 0,
		});
		expect((await w.links(t.id))[0]?.state).toBe("open");
		expect(await w.send("push", push(commits))).toEqual({
			linked: 0,
			moved: 0,
		});
		expect(await w.statusOf(t.id)).toBe("Por hacer");
		const [link] = await w.links(t.id);
		expect(link).toMatchObject({
			kind: "commit",
			externalId: `commit:${sha(1)}`,
			sha: sha(1),
			number: null,
			title: "PUL-1 first step",
			state: "merged",
			author: "octo",
		});
		const detail = await getTaskById(w.ctx, w.admin, t.id);
		expect(detail.links[0]?.sha).toBe(sha(1).slice(0, 7));
	});

	it("a commit on the default branch stays merged when main is merged into a branch", async () => {
		const w = await world();
		const t = await w.task();
		const commits = [{ id: sha(3), message: "PUL-1 on main" }];
		await w.send("push", push(commits));
		expect((await w.links(t.id))[0]?.state).toBe("merged");
		expect(await w.send("push", push(commits, "feat/x"))).toEqual({
			linked: 0,
			moved: 0,
		});
		expect((await w.links(t.id))[0]?.state).toBe("merged");
		expect(await w.events(t.id, "link_state")).toHaveLength(0);
	});

	it("a ping only marks the integration as heard from", async () => {
		const w = await world();
		w.ctx.advance(5_000);
		expect(await w.send("ping", { zen: "Keep it logically awesome." })).toEqual(
			{ linked: 0, moved: 0 },
		);
		const [integration] = await listGithubIntegrations(w.ctx, w.admin, w.ws.id);
		expect(integration?.lastEventAt).toBe(w.ctx.now());
	});

	it("deliveries are remembered for seven days", async () => {
		const w = await world();
		await w.task();
		await w.send("pull_request", pr());
		w.ctx.advance(6 * 24 * 60 * 60 * 1000);
		expect((await purgeExpired(w.ctx)).githubDeliveries).toBe(0);
		w.ctx.advance(2 * 24 * 60 * 60 * 1000);
		expect((await purgeExpired(w.ctx)).githubDeliveries).toBe(1);
		expect(await w.ctx.db.select().from(integrationDeliveries)).toHaveLength(0);
	});
});
