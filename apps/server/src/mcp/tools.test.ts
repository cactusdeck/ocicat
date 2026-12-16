import {
	addRelation,
	createComment,
	createCustomField,
	createGithubIntegration,
	createLabel,
	createProject,
	createTask,
	createTasks,
	createTemplate,
	deleteLabel,
	deleteTask,
	handleGithubEvent,
	listActivity,
	listLabels,
	listNotifications,
	listStatuses,
	listTasks,
	MAX_CYCLE_EDGES,
	moveTask,
	schema,
	setAgentInstructions,
	setSubscription,
	updateProfile,
	updateProject,
	updateStatus,
	updateWorkspace,
} from "@ocicat/core";
import { describe, expect, it } from "vitest";
import { mintToken } from "../testing/bearer";
import { bootMcp, call } from "../testing/mcp";

const WRITE_TOOLS = [
	"create_issue",
	"update_issue",
	"bulk_update",
	"add_comment",
	"link_issues",
	"claim_issue",
	"release_issue",
	"undo",
	"move_issue",
	"restore_issue",
	"update_comment",
	"delete_comment",
	"react",
	"create_label",
	"update_label",
	"mark_read",
	"attach_file",
	"create_cycle",
	"update_cycle",
	"create_milestone",
	"update_milestone",
];
const READ_TOOLS = [
	"get_cycle",
	"search_issues",
	"get_issue",
	"list_projects",
	"my_queue",
	"get_context",
	"list_inbox",
	"get_activity",
	"get_attachment",
];

async function boot() {
	const r = await bootMcp();
	const tok = await mintToken(r.ana, r.ws.id);
	const c = await r.connect(tok.token, { name: "Claude Desktop" });
	const statuses = await listStatuses(r.t.ctx, r.admin, r.open.id);
	await createLabel(r.t.ctx, r.admin, r.ws.id, { name: "bug", color: "red" });
	await createLabel(r.t.ctx, r.admin, r.ws.id, { name: "ui", color: "blue" });
	return { r, tok, c, statuses };
}

type Item = Record<string, unknown>;
const items = (d: Record<string, unknown>, key = "items") => d[key] as Item[];

describe("tools/list", () => {
	it("offers the closed list, without delete_issue by default", async () => {
		const { c } = await boot();
		const { tools } = await c.listTools();
		expect(tools.map((t) => t.name).sort()).toEqual(
			[...READ_TOOLS, ...WRITE_TOOLS].sort(),
		);
	});

	it("offers nothing to administer webhooks, GitHub, imports or exports: tokens do not administer", async () => {
		const { c } = await boot();
		const { tools } = await c.listTools();
		const names = tools.map((t) => t.name);
		expect(
			names.filter((n) => /webhook|github|integration|import|export/i.test(n)),
		).toEqual([]);
		expect(names).toHaveLength(READ_TOOLS.length + WRITE_TOOLS.length);
	});

	it("search_issues names its due date range, as the calendar asks for a month", async () => {
		const { c } = await boot();
		const { tools } = await c.listTools();
		const search = tools.find((t) => t.name === "search_issues");
		expect(search?.description).toMatch(/dueAfter/);
		expect(search?.description).toMatch(/dueBefore/);
	});

	it("describes each tool briefly, in English, with an example reference and a strict object schema", async () => {
		const { c } = await boot();
		const { tools } = await c.listTools();
		for (const t of tools) {
			expect(t.description?.length ?? 0, t.name).toBeGreaterThan(20);
			expect(t.description?.length ?? 0, t.name).toBeLessThanOrEqual(400);
			expect(t.description, t.name).toMatch(/e\.g\./);
			expect(t.description, t.name).not.toMatch(/[áéíóúñ¿¡]/i);
			expect(t.inputSchema.type, t.name).toBe("object");
			expect(
				(t.inputSchema as { additionalProperties?: boolean })
					.additionalProperties,
				t.name,
			).toBe(false);
		}
	});

	it("announces delete_issue only while the workspace allows it, also in a session already open", async () => {
		const { r, c } = await boot();
		const names = async () => (await c.listTools()).tools.map((t) => t.name);
		expect(await names()).not.toContain("delete_issue");
		await updateWorkspace(r.t.ctx, r.admin, r.ws.id, { mcpAllowDelete: true });
		expect(await names()).toContain("delete_issue");
		const made = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Borrable" }],
		});
		const ref = items(made.data, "created")[0]?.ref as string;
		const del = await call(c, "delete_issue", { issue: ref });
		expect(del.isError).toBe(false);
		expect(del.data.deleted).toBe(ref);
		expect((await call(c, "get_issue", { issue: ref })).isError).toBe(true);
		await updateWorkspace(r.t.ctx, r.admin, r.ws.id, { mcpAllowDelete: false });
		expect(await names()).not.toContain("delete_issue");
		expect((await call(c, "delete_issue", { issue: ref })).isError).toBe(true);
	});

	it("delete_issue called while it is off answers in the person's language, not with the SDK's English error", async () => {
		const { r, c } = await boot();
		const es = await call(c, "delete_issue", { issue: "OPN-1" });
		expect(es.isError).toBe(true);
		expect(es.text).toContain("borrar tareas");
		expect(es.text).not.toContain("not found");
		await updateProfile(r.t.ctx, r.admin, { locale: "en" });
		const en = await call(c, "delete_issue", { issue: "OPN-1" });
		expect(en.isError).toBe(true);
		expect(en.text).toContain("deleting tasks");
		expect(en.text).not.toContain("borrar");
	});
});

describe("create_issue and get_issue", () => {
	it("creates three tasks from human references in one call", async () => {
		const { c, statuses } = await boot();
		const second = statuses[1]?.name as string;
		const res = await call(c, "create_issue", {
			issues: [
				{
					project: "OPN",
					title: "One",
					priority: "high",
					assignees: ["me"],
					labels: ["bug"],
					dueDate: "2026-03-31",
				},
				{ project: "Open", title: "Two", status: second },
				{ project: "opn", title: "Three", description: "Detail" },
			],
		});
		expect(res.isError, res.text).toBe(false);
		const created = items(res.data, "created");
		expect(created.map((t) => t.ref)).toEqual(["OPN-1", "OPN-2", "OPN-3"]);
		expect(created[0]).toMatchObject({ title: "One", priority: "high" });
		const one = await call(c, "get_issue", { issue: "opn-1" });
		expect(one.data).toMatchObject({
			ref: "OPN-1",
			title: "One",
			priority: "high",
			assignees: ["Ana"],
			labels: ["bug"],
			due: "2026-03-31",
		});
		const two = await call(c, "get_issue", { issue: "OPN-2" });
		expect(two.data.status).toBe(second);
	});

	it("a bad item rejects the whole call and names its position", async () => {
		const { c, r } = await boot();
		const res = await call(c, "create_issue", {
			issues: [
				{ project: "OPN", title: "Good" },
				{ project: "OPN", title: "Bad", status: "Does not exist" },
			],
		});
		expect(res.isError).toBe(true);
		expect(res.text).toContain("status");
		const after = await call(c, "search_issues", { project: "OPN" });
		expect(after.data.total).toBe(0);
		expect(r.t.mcp.size()).toBe(1);
	});

	it("checks real calendar dates (core), not just the pattern", async () => {
		const { c } = await boot();
		const res = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Date", dueDate: "2026-02-30" }],
		});
		expect(res.isError).toBe(true);
		expect(res.text.toLowerCase()).toMatch(/due|fecha|date/);
	});

	it("an invalid status answers with the list of valid statuses, in the owner's language", async () => {
		const { c, r, statuses } = await boot();
		await call(c, "create_issue", { issues: [{ project: "OPN", title: "T" }] });
		const bad = await call(c, "update_issue", {
			issue: "OPN-1",
			status: "Nope",
		});
		expect(bad.isError).toBe(true);
		for (const s of statuses) expect(bad.text).toContain(s.name);
		expect(bad.text).toContain("Valores válidos");
		await updateProfile(r.t.ctx, r.admin, { locale: "en" });
		const en = await call(c, "update_issue", {
			issue: "OPN-1",
			status: "Nope",
		});
		expect(en.text).toContain("Valid values");
		expect(en.text).not.toContain("Valores");
	});

	it("an unknown assignee lists the people who can be assigned, with masked emails", async () => {
		const { c } = await boot();
		const res = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "T", assignees: ["Zoe"] }],
		});
		expect(res.isError).toBe(true);
		expect(res.text).toContain("assignees");
		expect(res.text).toContain("Ana");
		expect(res.text).not.toContain("ana@example.com");
	});

	it("trims long descriptions to 2000 characters with a notice; detail full returns more and the last 10 comments", async () => {
		const { c, r } = await boot();
		const long = "x".repeat(5000);
		const made = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Long one", description: long }],
		});
		expect(made.isError, made.text).toBe(false);
		const sum = await call(c, "get_issue", { issue: "OPN-1" });
		const d = sum.data.description as string;
		expect(d.startsWith("x".repeat(2000))).toBe(true);
		expect(d).not.toContain("x".repeat(2001));
		expect(d).toContain("5000");
		expect(d).toContain("detail");
		expect(sum.data.comments).toBeUndefined();
		const task = await r.ana.get<{ id: string }>(
			`/workspaces/${r.ws.id}/tasks/OPN-1`,
		);
		for (let i = 1; i <= 12; i++)
			await createComment(r.t.ctx, r.admin, task.body.id, { body: `c${i}` });
		const full = await call(c, "get_issue", { issue: "OPN-1", detail: "full" });
		expect((full.data.description as string).length).toBe(5000);
		const comments = items(full.data, "comments");
		expect(comments).toHaveLength(10);
		expect(comments[0]?.body).toBe("c3");
		expect(comments[9]?.body).toBe("c12");
		expect(comments[0]?.author).toBe("Ana");
		expect(typeof full.data.id).toBe("string");
	});

	it("shows the pull requests and commits linked from GitHub", async () => {
		const { c, r } = await boot();
		await call(c, "create_issue", { issues: [{ project: "OPN", title: "T" }] });
		const plain = await call(c, "get_issue", { issue: "OPN-1" });
		expect(plain.data.links).toBeUndefined();
		const { integration } = await createGithubIntegration(
			r.t.ctx,
			r.admin,
			r.ws.id,
			{ label: "acme/web" },
		);
		await handleGithubEvent(r.t.ctx, integration.id, "pull_request", "d1", {
			action: "opened",
			pull_request: {
				number: 12,
				title: "OPN-1 login",
				body: null,
				html_url: "https://github.com/acme/web/pull/12",
				state: "open",
				draft: false,
				merged: false,
				user: { login: "octo" },
				head: { ref: "main" },
			},
			repository: { full_name: "acme/web" },
		});
		const res = await call(c, "get_issue", { issue: "OPN-1" });
		expect(res.data.links).toEqual([
			{
				kind: "pr",
				ref: "acme/web#12",
				title: "OPN-1 login",
				state: "open",
				author: "octo",
				url: "https://github.com/acme/web/pull/12",
			},
		]);
	});

	it("an unknown task reference is an error that names the field", async () => {
		const { c } = await boot();
		const res = await call(c, "get_issue", { issue: "OPN-99" });
		expect(res.isError).toBe(true);
		expect(res.text).toContain("OPN-99");
	});
});

describe("search_issues and my_queue", () => {
	async function seed() {
		const b = await boot();
		const { c, statuses } = b;
		await call(c, "create_issue", {
			issues: [
				{
					project: "OPN",
					title: "Login broken",
					priority: "urgent",
					labels: ["bug"],
					assignees: ["me"],
					dueDate: "2026-01-10",
				},
				{
					project: "OPN",
					title: "Mejorar login",
					priority: "low",
					labels: ["ui"],
					dueDate: "2026-06-01",
				},
				{
					project: "OPN",
					title: "Export CSV",
					priority: "high",
					assignees: ["me"],
					status: statuses[1]?.name,
				},
			],
		});
		return b;
	}

	it("filters by text, status, assignee, labels, priority and due date", async () => {
		const { c, statuses } = await seed();
		const refs = async (args: Record<string, unknown>) =>
			items((await call(c, "search_issues", args)).data).map((t) => t.ref);
		expect(await refs({ query: "login" })).toEqual(
			expect.arrayContaining(["OPN-1", "OPN-2"]),
		);
		expect(await refs({ query: "OPN-3" })).toEqual(["OPN-3"]);
		expect(await refs({ project: "OPN", status: statuses[1]?.name })).toEqual([
			"OPN-3",
		]);
		expect(await refs({ status: "unstarted" })).toEqual(
			expect.arrayContaining(["OPN-1", "OPN-2"]),
		);
		expect(await refs({ assignee: "me" })).toEqual(
			expect.arrayContaining(["OPN-1", "OPN-3"]),
		);
		expect(await refs({ assignee: "me" })).not.toContain("OPN-2");
		expect(await refs({ labels: ["ui"] })).toEqual(["OPN-2"]);
		expect(await refs({ priority: "urgent" })).toEqual(["OPN-1"]);
		expect(await refs({ dueBefore: "2026-03-01" })).toEqual(["OPN-1"]);
		expect(await refs({ dueAfter: "2026-03-01" })).not.toContain("OPN-1");
		expect(
			await refs({ dueAfter: "2026-01-10", dueBefore: "2026-01-10" }),
		).toEqual(["OPN-1"]);
		expect(
			await refs({ dueAfter: "2026-01-11", dueBefore: "2026-06-01" }),
		).toEqual(["OPN-2"]);
	});

	it("a due-date window the wrong way round names the failing value", async () => {
		const { c } = await seed();
		const bad = await call(c, "search_issues", {
			dueAfter: "2026-04-01",
			dueBefore: "2026-03-01",
		});
		expect(bad.isError).toBe(true);
		expect(bad.text).toContain("dueAfter");
		expect(bad.text).toContain("must not be later than dueBefore");
		const fake = await call(c, "search_issues", { dueAfter: "2026-02-30" });
		expect(fake.isError).toBe(true);
	});

	it("sorts by rank, updated, due, priority or created; updated by default", async () => {
		const { c, r } = await seed();
		// OPN-2 goes to the top of the project's order (the backlog order the team keeps).
		const second = await call(c, "get_issue", {
			issue: "OPN-2",
			detail: "full",
		});
		await moveTask(r.t.ctx, r.admin, second.data.id as string, {
			keepStatus: true,
			atStart: true,
		});
		r.t.ctx.advance(1);
		await call(c, "update_issue", {
			issue: "OPN-1",
			title: "Login broken now",
		});
		const sorted = async (sort?: string) =>
			items(
				(
					await call(c, "search_issues", {
						project: "OPN",
						...(sort ? { sort } : {}),
					})
				).data,
			).map((t) => t.ref);
		expect(await sorted("rank")).toEqual(["OPN-2", "OPN-1", "OPN-3"]);
		// Urgent first; the earliest due first and tasks without a due date last.
		expect(await sorted("priority")).toEqual(["OPN-1", "OPN-3", "OPN-2"]);
		expect(await sorted("due")).toEqual(["OPN-1", "OPN-2", "OPN-3"]);
		// The most recent first.
		expect((await sorted("updated"))[0]).toBe("OPN-1");
		expect(await sorted()).toEqual(await sorted("updated"));
		r.t.ctx.advance(1);
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "The newest one" }],
		});
		expect((await sorted("created"))[0]).toBe("OPN-4");
		const bad = await call(c, "search_issues", { sort: "points" });
		expect(bad.isError).toBe(true);
		expect(bad.text).toContain("rank");
	});

	it("a status name needs its project; the error says so", async () => {
		const { c, statuses } = await seed();
		const res = await call(c, "search_issues", { status: statuses[1]?.name });
		expect(res.isError).toBe(true);
		expect(res.text).toContain("project");
	});

	it("pages with a cursor, 2 at a time, and reports the total", async () => {
		const { c } = await seed();
		const first = await call(c, "search_issues", { project: "OPN", limit: 2 });
		expect(items(first.data)).toHaveLength(2);
		expect(first.data.total).toBe(3);
		expect(typeof first.data.nextCursor).toBe("string");
		const second = await call(c, "search_issues", {
			project: "OPN",
			limit: 2,
			cursor: first.data.nextCursor,
		});
		expect(items(second.data)).toHaveLength(1);
		expect(second.data.nextCursor).toBeUndefined();
		const seen = [...items(first.data), ...items(second.data)].map(
			(t) => t.ref,
		);
		expect(new Set(seen).size).toBe(3);
	});

	it("compact items omit empty fields; detail full adds ids, dates and counts", async () => {
		const { c } = await seed();
		const compact =
			items((await call(c, "search_issues", { query: "csv" })).data)[0] ?? {};
		expect(compact).toMatchObject({
			ref: "OPN-3",
			title: "Export CSV",
			priority: "high",
		});
		expect(compact.labels).toBeUndefined();
		expect(compact.id).toBeUndefined();
		const full =
			items(
				(await call(c, "search_issues", { query: "csv", detail: "full" })).data,
			)[0] ?? {};
		expect(typeof full.id).toBe("string");
		expect(typeof full.updatedAt).toBe("string");
	});

	it("my_queue lists what is assigned to the token's person, urgent first, not done", async () => {
		const { c, statuses } = await seed();
		const q = await call(c, "my_queue", {});
		expect(items(q.data).map((t) => t.ref)).toEqual(["OPN-1", "OPN-3"]);
		await call(c, "update_issue", {
			issue: "OPN-1",
			status: statuses.find((s) => s.category === "done")?.name,
		});
		expect(
			items((await call(c, "my_queue", {})).data).map((t) => t.ref),
		).toEqual(["OPN-3"]);
		const paged = await call(c, "my_queue", { limit: 1, project: "OPN" });
		expect(items(paged.data)).toHaveLength(1);
	});
});

describe("update_issue, bulk_update, comments and links", () => {
	it("updates with human references and reports the result compactly", async () => {
		const { c, statuses } = await boot();
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Base" }],
		});
		const res = await call(c, "update_issue", {
			issue: "OPN-1",
			title: "New",
			status: statuses[1]?.name,
			addAssignees: ["me"],
			addLabels: ["bug", "ui"],
			removeLabels: ["ui"],
			dueDate: "2026-04-01",
			estimate: 3,
		});
		expect(res.isError, res.text).toBe(false);
		expect(res.data).toMatchObject({
			ref: "OPN-1",
			title: "New",
			status: statuses[1]?.name,
			assignees: ["Ana"],
			labels: ["bug"],
			due: "2026-04-01",
			estimate: 3,
		});
	});

	it("update_issue with nothing to change says so", async () => {
		const { c } = await boot();
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Base" }],
		});
		const res = await call(c, "update_issue", { issue: "OPN-1" });
		expect(res.isError).toBe(true);
	});

	it("bulk_update changes 100 tasks at once; 101 is an error", async () => {
		const { c, r, statuses } = await boot();
		const target = statuses.find((s) => s.category === "done")?.name;
		for (let i = 0; i < 5; i++)
			await createTasks(
				r.t.ctx,
				r.admin,
				Array.from({ length: 20 }, (_, k) => ({
					projectId: r.open.id,
					title: `T${i}-${k}`,
				})),
			);
		const refs = Array.from({ length: 100 }, (_, i) => `OPN-${i + 1}`);
		const ok = await call(c, "bulk_update", {
			issues: refs,
			changes: { status: target, priority: "low" },
		});
		expect(ok.isError, ok.text).toBe(false);
		expect(ok.data.updated).toBe(100);
		expect((await call(c, "get_issue", { issue: "OPN-100" })).data.status).toBe(
			target,
		);
		const tooMany = await call(c, "bulk_update", {
			issues: [...refs, "OPN-101"],
			changes: { priority: "high" },
		});
		expect(tooMany.isError).toBe(true);
		expect(tooMany.text).toContain("100");
	});

	it("a bulk change that fails on one task changes none and names the task", async () => {
		const { c } = await boot();
		await call(c, "create_issue", { issues: [{ project: "OPN", title: "A" }] });
		const res = await call(c, "bulk_update", {
			issues: ["OPN-1", "OPN-77"],
			changes: { priority: "high" },
		});
		expect(res.isError).toBe(true);
		expect(res.text).toContain("OPN-77");
		expect(
			(await call(c, "get_issue", { issue: "OPN-1" })).data.priority,
		).toBeUndefined();
	});

	it("adds a comment by reference", async () => {
		const { c, r } = await boot();
		await call(c, "create_issue", { issues: [{ project: "OPN", title: "A" }] });
		const res = await call(c, "add_comment", {
			issue: "OPN-1",
			body: "Tested on staging",
		});
		expect(res.isError, res.text).toBe(false);
		expect(res.data.commented).toBe("OPN-1");
		const task = await r.ana.get<{ id: string }>(
			`/workspaces/${r.ws.id}/tasks/OPN-1`,
		);
		const feed = await listActivity(r.t.ctx, r.admin, task.body.id);
		const comment = feed.items.find((i) => i.type === "comment");
		expect(comment?.type === "comment" && comment.comment.body).toBe(
			"Tested on staging",
		);
	});

	it("links and unlinks two tasks; a task cannot block itself", async () => {
		const { c } = await boot();
		await call(c, "create_issue", {
			issues: [
				{ project: "OPN", title: "A" },
				{ project: "OPN", title: "B" },
			],
		});
		const link = await call(c, "link_issues", {
			issue: "OPN-1",
			target: "OPN-2",
			type: "blocks",
		});
		expect(link.isError, link.text).toBe(false);
		expect(link.data.linked).toBe("OPN-1 blocks OPN-2");
		const shown = await call(c, "get_issue", { issue: "OPN-2" });
		expect(JSON.stringify(shown.data.relations)).toContain("OPN-1");
		const gone = await call(c, "link_issues", {
			issue: "OPN-1",
			target: "OPN-2",
			type: "blocks",
			remove: true,
		});
		expect(gone.isError, gone.text).toBe(false);
		expect(gone.data.unlinked).toBe("OPN-1 blocks OPN-2");
		expect(
			(
				await call(c, "link_issues", {
					issue: "OPN-1",
					target: "OPN-1",
					type: "relates",
				})
			).isError,
		).toBe(true);
	});

	it("a blocks link that closes a cycle tells the agent the path and what to do", async () => {
		const { r, c } = await boot();
		await call(c, "create_issue", {
			issues: [
				{ project: "OPN", title: "A" },
				{ project: "OPN", title: "B" },
				{ project: "OPN", title: "C" },
			],
		});
		for (const [issue, target] of [
			["OPN-1", "OPN-2"],
			["OPN-2", "OPN-3"],
		])
			await call(c, "link_issues", { issue, target, type: "blocks" });
		const res = await call(c, "link_issues", {
			issue: "OPN-3",
			target: "OPN-1",
			type: "blocks",
		});
		expect(res.isError).toBe(true);
		expect(res.text).toContain("OPN-3 → OPN-1 → OPN-2 → OPN-3");
		expect(res.text).toMatch(/remove/i);
		expect(res.text).not.toContain("null");
		await updateProfile(r.t.ctx, r.admin, { locale: "en" });
		const en = await call(c, "link_issues", {
			issue: "OPN-3",
			target: "OPN-1",
			type: "blocks",
		});
		expect(en.isError).toBe(true);
		expect(en.text).toContain("OPN-3 → OPN-1 → OPN-2 → OPN-3");
		expect(en.text).toContain("blocking cycle");
		expect(en.text).not.toContain("tareas");
	});

	it("a blocks link past the cycle search's bound is refused in the token owner's language", async () => {
		const { r, c, statuses } = await boot();
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Extra" }],
		});
		// A chain longer than the search reads (MAX_CYCLE_EDGES), written straight to the tables.
		const length = MAX_CYCLE_EDGES + 2;
		const now = r.t.ctx.now();
		const chain = Array.from({ length }, (_, i) => ({
			id: `chain-${i}`,
			number: 1000 + i,
			title: `n${i}`,
			searchText: `n${i}`,
			description: "",
			priority: "none",
			projectId: r.open.id,
			statusId: statuses[0]?.id ?? "",
			rank: `y${String(i).padStart(5, "0")}`,
			createdAt: now,
			updatedAt: now,
		}));
		for (let i = 0; i < chain.length; i += 50)
			await r.t.ctx.db.insert(schema.tasks).values(chain.slice(i, i + 50));
		const links = chain.slice(1).map((to, i) => ({
			id: `link-${i}`,
			fromTaskId: chain[i]?.id ?? "",
			toTaskId: to.id,
			type: "blocks",
			createdBy: null,
			createdAt: now,
		}));
		for (let i = 0; i < links.length; i += 100)
			await r.t.ctx.db
				.insert(schema.taskRelations)
				.values(links.slice(i, i + 100));
		const link = () =>
			call(c, "link_issues", {
				issue: "OPN-1",
				target: "OPN-1000",
				type: "blocks",
			});
		const es = await link();
		expect(es.isError).toBe(true);
		expect(es.text).toContain("5.000");
		expect(es.text).toContain("dependencias");
		await updateProfile(r.t.ctx, r.admin, { locale: "en" });
		const en = await link();
		expect(en.isError).toBe(true);
		expect(en.text).toContain("5,000");
		expect(en.text).not.toMatch(/dependencias|quita/i);
	}, 60_000);

	it("removing a link that does not exist is an error, not silence", async () => {
		const { c } = await boot();
		await call(c, "create_issue", {
			issues: [
				{ project: "OPN", title: "A" },
				{ project: "OPN", title: "B" },
			],
		});
		const res = await call(c, "link_issues", {
			issue: "OPN-1",
			target: "OPN-2",
			type: "relates",
			remove: true,
		});
		expect(res.isError).toBe(true);
	});
});

describe("list_projects and get_context", () => {
	it("lists readable projects compactly; full adds statuses and labels", async () => {
		const { c } = await boot();
		const sum = await call(c, "list_projects", {});
		expect(
			items(sum.data, "projects")
				.map((p) => p.key)
				.sort(),
		).toEqual(["OPN", "SEC"]);
		const paged = await call(c, "list_projects", { limit: 1 });
		expect(items(paged.data, "projects")).toHaveLength(1);
		const next = await call(c, "list_projects", {
			limit: 1,
			cursor: paged.data.nextCursor,
		});
		expect(items(next.data, "projects")).toHaveLength(1);
		expect(next.data.nextCursor).toBeUndefined();
	});

	it("detail full on list_projects includes statuses and labels, capped at 50 projects (C14)", async () => {
		const { c, r } = await boot();
		for (let i = 0; i < 53; i++)
			await createProject(r.t.ctx, r.admin, r.ws.id, {
				name: `Project ${i}`,
				key: `Q${i.toString(36).toUpperCase()}X`,
			});
		const full = await call(c, "list_projects", { detail: "full", limit: 50 });
		expect(full.isError, full.text).toBe(false);
		const projects = items(full.data, "projects");
		expect(projects).toHaveLength(50);
		expect(typeof full.data.nextCursor).toBe("string");
		expect(projects[0]?.statuses).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/\((unstarted|started|done|canceled)\)$/),
			]),
		);
		expect(full.data.labels).toEqual(["bug", "ui"]);
		const summary = await call(c, "list_projects", {});
		expect(items(summary.data, "projects")[0]?.statuses).toBeUndefined();
		expect(summary.data.labels).toBeUndefined();
	});

	it("get_context returns the statuses and labels of one project", async () => {
		const { c, statuses } = await boot();
		const ctxFull = await call(c, "get_context", { project: "OPN" });
		expect(ctxFull.data.statuses).toEqual(
			statuses.map((s) => ({ name: s.name, category: s.category })),
		);
		expect(ctxFull.data.labels).toEqual(["bug", "ui"]);
	});

	it("get_context returns the project's statuses, labels and agent instructions, and the session id", async () => {
		const { c, r } = await boot();
		await setAgentInstructions(
			r.t.ctx,
			r.admin,
			r.open.id,
			"Prefix titles with fix:.",
		);
		const res = await call(c, "get_context", { project: "opn" });
		expect(res.data).toMatchObject({
			project: { key: "OPN", name: "Open" },
			instructions: "Prefix titles with fix:.",
		});
		expect(typeof res.data.session).toBe("string");
	});

	it("get_context without a project is the overview: who you are, your scope and your projects", async () => {
		const { c } = await boot();
		const res = await call(c, "get_context", {});
		expect(res.data).toMatchObject({
			workspace: "Team One",
			you: { name: "Ana", scope: "write" },
		});
		expect(
			items(res.data, "projects")
				.map((p) => p.key)
				.sort(),
		).toEqual(["OPN", "SEC"]);
	});
});

describe("claims and undo", () => {
	it("one agent claims a task; another is told who holds it; the holder can release", async () => {
		const { c, r } = await boot();
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Contested" }],
		});
		const beaTok = await mintToken(r.bea.client, r.ws.id);
		const other = await r.connect(beaTok.token, { name: "Another agent" });
		const claim = await call(c, "claim_issue", { issue: "OPN-1" });
		expect(claim.isError, claim.text).toBe(false);
		expect(claim.data.ref).toBe("OPN-1");
		expect(typeof claim.data.claimedUntil).toBe("string");
		const clash = await call(other, "claim_issue", { issue: "OPN-1" });
		expect(clash.isError).toBe(true);
		expect(clash.text).toContain("Ana");
		const seen = await call(other, "get_issue", { issue: "OPN-1" });
		expect(JSON.stringify(seen.data.claim)).toContain("Ana");
		expect(
			(await call(other, "release_issue", { issue: "OPN-1" })).isError,
		).toBe(true);
		const freed = await call(c, "release_issue", { issue: "OPN-1" });
		expect(freed.data.released).toBe(true);
		expect((await call(other, "claim_issue", { issue: "OPN-1" })).isError).toBe(
			false,
		);
	});

	it("undo reverts a whole agent session, or one event found in the history", async () => {
		const { c, statuses } = await boot();
		const info = await call(c, "get_context", {});
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Short-lived" }],
		});
		await call(c, "update_issue", { issue: "OPN-1", title: "Changed" });
		const full = await call(c, "get_issue", { issue: "OPN-1", detail: "full" });
		const titleEvent = items(full.data, "recentChanges").find(
			(e) => e.kind === "title",
		);
		expect(typeof titleEvent?.id).toBe("string");
		const one = await call(c, "undo", { eventId: titleEvent?.id });
		expect(one.isError, one.text).toBe(false);
		expect((await call(c, "get_issue", { issue: "OPN-1" })).data.title).toBe(
			"Short-lived",
		);
		const all = await call(c, "undo", { sessionId: info.data.session });
		expect(all.isError, all.text).toBe(false);
		expect(all.data.undone).toBeGreaterThan(0);
		expect((await call(c, "get_issue", { issue: "OPN-1" })).isError).toBe(true);
		expect(statuses.length).toBeGreaterThan(0);
	});

	it("undo needs exactly one of eventId and sessionId", async () => {
		const { c } = await boot();
		const none = await call(c, "undo", {});
		expect(none.isError).toBe(true);
		expect(none.text).toContain("eventId");
		expect(none.text).toContain("sessionId");
		expect(
			(await call(c, "undo", { eventId: "a", sessionId: "b" })).isError,
		).toBe(true);
	});

	it("a task linked by an earlier relation stays out of the picture (relations written by core show up in get_issue)", async () => {
		const { c, r } = await boot();
		await call(c, "create_issue", {
			issues: [
				{ project: "OPN", title: "A" },
				{ project: "OPN", title: "B" },
			],
		});
		const a = await r.ana.get<{ id: string }>(
			`/workspaces/${r.ws.id}/tasks/OPN-1`,
		);
		await addRelation(r.t.ctx, r.admin, a.body.id, {
			type: "relates",
			taskId: "OPN-2",
		});
		const res = await call(c, "get_issue", { issue: "OPN-1" });
		expect(JSON.stringify(res.data.relations)).toContain("OPN-2");
	});
});

describe("types, epics, custom fields and templates", () => {
	async function withFields() {
		const b = await boot();
		const { r } = b;
		const severity = await createCustomField(r.t.ctx, r.admin, r.open.id, {
			name: "Severity",
			kind: "select",
			options: [{ name: "Low" }, { name: "Crítica" }],
		});
		await createCustomField(r.t.ctx, r.admin, r.open.id, {
			name: "Reviewer",
			kind: "person",
		});
		await createCustomField(r.t.ctx, r.admin, r.open.id, {
			name: "Points",
			kind: "number",
		});
		await createCustomField(r.t.ctx, r.admin, r.open.id, {
			name: "Área",
			kind: "text",
		});
		return { ...b, severity };
	}

	it("creates a bug with fields by name (case and accents ignored) and reads them back readable", async () => {
		const { c } = await withFields();
		const res = await call(c, "create_issue", {
			issues: [
				{
					project: "OPN",
					title: "Crashes on start",
					type: "bug",
					fields: {
						severity: "CRITICA",
						reviewer: "me",
						points: 3,
						area: "Login",
					},
				},
			],
		});
		expect(res.isError, res.text).toBe(false);
		expect(items(res.data, "created")[0]).toMatchObject({ type: "bug" });
		const one = await call(c, "get_issue", { issue: "OPN-1" });
		expect(one.data).toMatchObject({
			type: "bug",
			fields: {
				Severity: "Crítica",
				Reviewer: "Ana",
				Points: 3,
				Área: "Login",
			},
		});
		const cleared = await call(c, "update_issue", {
			issue: "OPN-1",
			fields: { points: null },
		});
		expect(cleared.isError, cleared.text).toBe(false);
		const after = await call(c, "get_issue", { issue: "OPN-1" });
		expect(after.data.fields).not.toHaveProperty("Points");
	});

	it("an invalid option lists the valid options; an unknown field lists the valid fields", async () => {
		const { c } = await withFields();
		const badOption = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "X", fields: { severity: "Media" } }],
		});
		expect(badOption.isError).toBe(true);
		expect(badOption.text).toContain("Severity");
		expect(badOption.text).toContain("Low");
		expect(badOption.text).toContain("Crítica");
		const badField = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "X", fields: { nothing: "x" } }],
		});
		expect(badField.isError).toBe(true);
		expect(badField.text).toContain("Reviewer");
		expect(badField.text).toContain("Points");
		const made = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Real", fields: { points: 5 } }],
		});
		expect(made.isError, made.text).toBe(false);
		const badNumber = await call(c, "update_issue", {
			issue: "OPN-1",
			fields: { points: "twelve" },
		});
		expect(badNumber.isError).toBe(true);
		expect(badNumber.text).toContain("Campo: fields.Points");
		expect(badNumber.text).toMatch(/número/);
		const after = await call(c, "get_issue", { issue: "OPN-1" });
		expect(after.data.fields).toEqual({ Points: 5 });
	});

	it("links a task to an epic by reference, shows it as a ref and unlinks it with none", async () => {
		const { c } = await boot();
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Big epic", type: "epic" }],
		});
		const made = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Part", epic: "opn-1" }],
		});
		expect(made.isError, made.text).toBe(false);
		expect(items(made.data, "created")[0]).toMatchObject({ epic: "OPN-1" });
		expect((await call(c, "get_issue", { issue: "OPN-2" })).data.epic).toBe(
			"OPN-1",
		);
		const byEpic = await call(c, "search_issues", {
			project: "OPN",
			epic: "OPN-1",
		});
		expect(items(byEpic.data).map((t) => t.ref)).toEqual(["OPN-2"]);
		const notEpic = await call(c, "update_issue", {
			issue: "OPN-2",
			epic: "OPN-2",
		});
		expect(notEpic.isError).toBe(true);
		const un = await call(c, "update_issue", { issue: "OPN-2", epic: "none" });
		expect(un.isError, un.text).toBe(false);
		expect(un.data).not.toHaveProperty("epic");
		const none = await call(c, "search_issues", {
			project: "OPN",
			epic: "none",
		});
		expect(items(none.data).map((t) => t.ref)).toContain("OPN-2");
	});

	it("shows a sub-task its parent's epic as epicFromParent, and search_issues finds it by that epic", async () => {
		const { c } = await boot();
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Big epic", type: "epic" }],
		});
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Mother", epic: "OPN-1" }],
		});
		const made = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Child", parent: "OPN-2" }],
		});
		expect(made.isError, made.text).toBe(false);
		const created = items(made.data, "created")[0];
		expect(created).toMatchObject({ epicFromParent: "OPN-1" });
		expect(created).not.toHaveProperty("epic");
		const got = await call(c, "get_issue", { issue: "OPN-3" });
		expect(got.data).toMatchObject({
			parent: "OPN-2",
			epicFromParent: "OPN-1",
		});
		expect(got.data).not.toHaveProperty("epic");
		const byEpic = await call(c, "search_issues", {
			project: "OPN",
			epic: "OPN-1",
		});
		const found = items(byEpic.data);
		expect(found.map((t) => t.ref).sort()).toEqual(["OPN-2", "OPN-3"]);
		expect(found.find((t) => t.ref === "OPN-3")).toMatchObject({
			epicFromParent: "OPN-1",
		});
		// An epic of its own wins and drops the mark.
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Another epic", type: "epic" }],
		});
		const own = await call(c, "update_issue", {
			issue: "OPN-3",
			epic: "OPN-4",
		});
		expect(own.data).toMatchObject({ epic: "OPN-4" });
		expect(own.data).not.toHaveProperty("epicFromParent");
	});

	it("searches by type and by select and person fields", async () => {
		const { c } = await withFields();
		await call(c, "create_issue", {
			issues: [
				{
					project: "OPN",
					title: "Bug A",
					type: "bug",
					fields: { severity: "Low", reviewer: "me" },
				},
				{
					project: "OPN",
					title: "Bug B",
					type: "bug",
					fields: { severity: "Crítica" },
				},
				{ project: "OPN", title: "Task" },
			],
		});
		const bugs = await call(c, "search_issues", { type: "bug" });
		expect(
			items(bugs.data)
				.map((t) => t.ref)
				.sort(),
		).toEqual(["OPN-1", "OPN-2"]);
		const crit = await call(c, "search_issues", {
			project: "OPN",
			fields: { severity: ["critica", "Low"], reviewer: "me" },
		});
		expect(crit.isError, crit.text).toBe(false);
		expect(items(crit.data).map((t) => t.ref)).toEqual(["OPN-1"]);
		const noProject = await call(c, "search_issues", {
			fields: { severity: "Low" },
		});
		expect(noProject.isError).toBe(true);
		const notFilterable = await call(c, "search_issues", {
			project: "OPN",
			fields: { points: "3" },
		});
		expect(notFilterable.isError).toBe(true);
		expect(notFilterable.text).toContain("Severity");
		// Case variants of one name would each resolve again: the filter is bounded.
		const variants = await call(c, "search_issues", {
			project: "OPN",
			fields: Object.fromEntries(
				Array.from({ length: 11 }, (_, i) => [
					`${" ".repeat(i)}severity`,
					"Low",
				]),
			),
		});
		expect(variants.isError).toBe(true);
		expect(variants.text).toContain("At most 10 fields");
	});

	it("bulk_update resolves field names in each task's project", async () => {
		const { c, r } = await withFields();
		const other = await createProject(r.t.ctx, r.admin, r.ws.id, {
			name: "Other",
			key: "OTR",
		});
		const otherSev = await createCustomField(r.t.ctx, r.admin, other.id, {
			name: "Severity",
			kind: "select",
			options: [{ name: "Crítica" }],
		});
		await call(c, "create_issue", {
			issues: [
				{ project: "OPN", title: "One" },
				{ project: "OTR", title: "Two" },
			],
		});
		const res = await call(c, "bulk_update", {
			issues: ["OPN-1", "OTR-1"],
			changes: { fields: { severity: "crítica" } },
		});
		expect(res.isError, res.text).toBe(false);
		expect(res.data.updated).toBe(2);
		const a = await call(c, "get_issue", { issue: "OPN-1" });
		const b = await call(c, "get_issue", { issue: "OTR-1" });
		expect(a.data.fields).toEqual({ Severity: "Crítica" });
		expect(b.data.fields).toEqual({ Severity: "Crítica" });
		expect(otherSev.options).toHaveLength(1);
		// A project without the field rejects the whole call and names the task.
		const bad = await call(c, "bulk_update", {
			issues: ["OPN-1", "OTR-1"],
			changes: { fields: { points: 1 } },
		});
		expect(bad.isError).toBe(true);
		expect(bad.text).toContain("OTR-1");
	});

	it("bulk_update changes the type and the epic of several tasks", async () => {
		const { c } = await boot();
		await call(c, "create_issue", {
			issues: [
				{ project: "OPN", title: "E", type: "epic" },
				{ project: "OPN", title: "A" },
				{ project: "OPN", title: "B" },
			],
		});
		const res = await call(c, "bulk_update", {
			issues: ["OPN-2", "OPN-3"],
			changes: { type: "story", epic: "OPN-1" },
		});
		expect(res.isError, res.text).toBe(false);
		const one = await call(c, "get_issue", { issue: "OPN-3" });
		expect(one.data).toMatchObject({ type: "story", epic: "OPN-1" });
	});

	it("create_issue with a template uses it as defaults, explicit values win, and reports what it dropped", async () => {
		const { c, r } = await withFields();
		const labels = await listLabels(r.t.ctx, r.admin, r.ws.id);
		const bug = labels.find((l) => l.name === "bug");
		const ui = labels.find((l) => l.name === "ui");
		await createTemplate(r.t.ctx, r.admin, r.open.id, {
			name: "Bug template",
			body: {
				type: "bug",
				title: "",
				description: "Steps to reproduce",
				priority: "high",
				labelIds: [bug?.id ?? "", ui?.id ?? ""],
				assigneeIds: [],
				estimate: 2,
				fields: {},
				subtasks: ["Reproduce", "Write a test"],
			},
		});
		await deleteLabel(r.t.ctx, r.admin, ui?.id ?? "");
		const res = await call(c, "create_issue", {
			issues: [
				{
					project: "OPN",
					title: "It hangs",
					template: "bug TEMPLATE",
					priority: "urgent",
				},
			],
		});
		expect(res.isError, res.text).toBe(false);
		expect(items(res.data, "created")[0]).toMatchObject({
			type: "bug",
			priority: "urgent",
			labels: ["bug"],
		});
		expect(JSON.stringify(res.data.dropped)).toContain("label");
		expect(JSON.stringify(res.data.dropped)).toContain(ui?.id ?? "?");
		const one = await call(c, "get_issue", { issue: "OPN-1" });
		expect(one.data).toMatchObject({
			description: "Steps to reproduce",
			estimate: 2,
			subtasks: "0/2",
		});
		const bad = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "X", template: "nothing" }],
		});
		expect(bad.isError).toBe(true);
		expect(bad.text).toContain("Bug template");
	});

	it("stays compact: no type, epic, fields or dropped on a plain task", async () => {
		const { c } = await withFields();
		const res = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Simple" }],
		});
		expect(res.data).not.toHaveProperty("dropped");
		const made = items(res.data, "created")[0] as Item;
		for (const k of ["type", "epic", "fields"])
			expect(made, k).not.toHaveProperty(k);
		const one = (await call(c, "get_issue", { issue: "OPN-1", detail: "full" }))
			.data;
		for (const k of ["type", "epic", "fields"])
			expect(one, k).not.toHaveProperty(k);
	});

	it("get_context and list_projects full list the fields and templates of a project", async () => {
		const { c, r } = await withFields();
		await createTemplate(r.t.ctx, r.admin, r.open.id, {
			name: "Template one",
			body: {
				type: "task",
				title: "",
				description: "",
				priority: "none",
				labelIds: [],
				assigneeIds: [],
				estimate: null,
				fields: {},
				subtasks: [],
			},
		});
		const ctx = await call(c, "get_context", { project: "OPN" });
		expect(ctx.data.templates).toEqual(["Template one"]);
		expect(ctx.data.fields).toEqual([
			{ name: "Severity", type: "select", options: ["Low", "Crítica"] },
			{ name: "Reviewer", type: "person" },
			{ name: "Points", type: "number" },
			{ name: "Área", type: "text" },
		]);
		const full = await call(c, "list_projects", { detail: "full" });
		const opn = items(full.data, "projects").find((p) => p.key === "OPN");
		expect(opn?.templates).toEqual(["Template one"]);
		expect(opn?.fields).toHaveLength(4);
		const sec = await call(c, "get_context", { project: "OPN" });
		expect(sec.isError).toBe(false);
	});
});

describe("parity batch 1: move, restore, comments, reactions, labels", () => {
	async function made(titles: string[], status?: string) {
		const b = await boot();
		await call(b.c, "create_issue", {
			issues: titles.map((title) => ({
				project: "OPN",
				title,
				...(status ? { status } : {}),
			})),
		});
		return b;
	}
	/** The refs of one column in board order (by rank, not by update time). */
	const order = async (b: Awaited<ReturnType<typeof boot>>, statusId: string) =>
		(
			await listTasks(b.r.t.ctx, b.r.admin, {
				projectId: b.r.open.id,
				statusId,
				limit: 50,
			})
		).items.map((t) => t.ref);

	it("move_issue changes status, goes to the top or bottom and sits before or after another task", async () => {
		const b = await made(["A", "B", "C"]);
		const [first, second] = [
			b.statuses[0]?.name as string,
			b.statuses[1]?.name as string,
		];
		const top = await call(b.c, "move_issue", {
			issue: "OPN-3",
			position: "top",
		});
		expect(top.isError, top.text).toBe(false);
		expect(top.data.ref).toBe("OPN-3");
		const byRank = async () =>
			(
				await listTasks(b.r.t.ctx, b.r.admin, {
					projectId: b.r.open.id,
					statusId: b.statuses[0]?.id as string,
					limit: 50,
				})
			).items.map((t) => t.ref);
		expect(await byRank()).toEqual(["OPN-3", "OPN-1", "OPN-2"]);
		await call(b.c, "move_issue", { issue: "OPN-3", position: "bottom" });
		expect(await byRank()).toEqual(["OPN-1", "OPN-2", "OPN-3"]);
		await call(b.c, "move_issue", { issue: "OPN-3", before: "OPN-2" });
		expect(await byRank()).toEqual(["OPN-1", "OPN-3", "OPN-2"]);
		await call(b.c, "move_issue", { issue: "OPN-1", after: "OPN-2" });
		expect(await byRank()).toEqual(["OPN-3", "OPN-2", "OPN-1"]);
		const st = await call(b.c, "move_issue", {
			issue: "OPN-2",
			status: second,
			position: "top",
		});
		expect(st.data.status).toBe(second);
		expect(first).toBeTruthy();
	});

	it("move_issue with before in another column also moves the status", async () => {
		const b = await made(["A", "B"]);
		const second = b.statuses[1]?.name as string;
		await call(b.c, "update_issue", { issue: "OPN-2", status: second });
		const res = await call(b.c, "move_issue", {
			issue: "OPN-1",
			before: "OPN-2",
		});
		expect(res.isError, res.text).toBe(false);
		expect(res.data.status).toBe(second);
		expect(await order(b, b.statuses[1]?.id as string)).toEqual([
			"OPN-1",
			"OPN-2",
		]);
	});

	it("move_issue with after in another column takes that column's status", async () => {
		const b = await made(["A", "B", "C"]);
		const second = b.statuses[1]?.name as string;
		await call(b.c, "update_issue", { issue: "OPN-2", status: second });
		await call(b.c, "update_issue", { issue: "OPN-3", status: second });
		const res = await call(b.c, "move_issue", {
			issue: "OPN-1",
			after: "OPN-2",
		});
		expect(res.isError, res.text).toBe(false);
		expect(res.data.status).toBe(second);
		expect(await order(b, b.statuses[1]?.id as string)).toEqual([
			"OPN-2",
			"OPN-1",
			"OPN-3",
		]);
	});

	it("move_issue explains bad calls with the valid values", async () => {
		const b = await made(["A", "B"]);
		const both = await call(b.c, "move_issue", {
			issue: "OPN-1",
			before: "OPN-2",
			after: "OPN-2",
		});
		expect(both.isError).toBe(true);
		expect(both.text).toContain("before");
		expect(both.text).toContain("position");
		const nothing = await call(b.c, "move_issue", { issue: "OPN-1" });
		expect(nothing.isError).toBe(true);
		const badStatus = await call(b.c, "move_issue", {
			issue: "OPN-1",
			status: "Does not exist",
		});
		expect(badStatus.isError).toBe(true);
		expect(badStatus.text).toContain(b.statuses[0]?.name as string);
		const badPos = await call(b.c, "move_issue", {
			issue: "OPN-1",
			position: "middle",
		});
		expect(badPos.isError).toBe(true);
		const badRef = await call(b.c, "move_issue", {
			issue: "OPN-1",
			before: "OPN-99",
		});
		expect(badRef.isError).toBe(true);
		expect(badRef.text).toContain("before");
		const secret = await call(b.c, "move_issue", {
			issue: "OPN-1",
			before: b.r.secretTask.id,
		});
		expect(secret.isError).toBe(true);
	});

	it("undo reverts the status a move_issue changed", async () => {
		const b = await made(["A"]);
		const second = b.statuses[1]?.name as string;
		const first = b.statuses[0]?.name as string;
		await call(b.c, "move_issue", { issue: "OPN-1", status: second });
		const full = await call(b.c, "get_issue", {
			issue: "OPN-1",
			detail: "full",
		});
		const ev = items(full.data, "recentChanges").find(
			(e) => e.kind === "status",
		);
		expect(typeof ev?.id).toBe("string");
		const undone = await call(b.c, "undo", { eventId: ev?.id });
		expect(undone.isError, undone.text).toBe(false);
		expect((await call(b.c, "get_issue", { issue: "OPN-1" })).data.status).toBe(
			first,
		);
	});

	it("restore_issue brings back a deleted task by reference", async () => {
		const b = await made(["Borrable"]);
		const t = await b.r.ana.get<{ id: string }>(
			`/workspaces/${b.r.ws.id}/tasks/OPN-1`,
		);
		await deleteTask(b.r.t.ctx, b.r.admin, t.body.id);
		expect((await call(b.c, "get_issue", { issue: "OPN-1" })).isError).toBe(
			true,
		);
		const res = await call(b.c, "restore_issue", { issue: "OPN-1" });
		expect(res.isError, res.text).toBe(false);
		expect(res.data.ref).toBe("OPN-1");
		expect((await call(b.c, "get_issue", { issue: "OPN-1" })).data.title).toBe(
			"Borrable",
		);
		// Restoring a live task changes nothing.
		expect((await call(b.c, "restore_issue", { issue: "OPN-1" })).isError).toBe(
			false,
		);
		const nope = await call(b.c, "restore_issue", { issue: "OPN-99" });
		expect(nope.isError).toBe(true);
		expect(nope.text).toContain("OPN-99");
	});

	it("update_comment edits an own comment found through get_issue full; another author's is forbidden", async () => {
		const b = await made(["A"]);
		const own = await call(b.c, "add_comment", {
			issue: "OPN-1",
			body: "First",
		});
		const t = await b.r.ana.get<{ id: string }>(
			`/workspaces/${b.r.ws.id}/tasks/OPN-1`,
		);
		const theirs = await createComment(b.r.t.ctx, bea(b), t.body.id, {
			body: "From Bea",
		});
		const full = await call(b.c, "get_issue", {
			issue: "OPN-1",
			detail: "full",
		});
		const listed = items(full.data, "comments");
		expect(listed.map((m) => m.id)).toEqual([own.data.commentId, theirs.id]);
		const edit = await call(b.c, "update_comment", {
			comment: own.data.commentId,
			body: "Edited",
		});
		expect(edit.isError, edit.text).toBe(false);
		const again = await call(b.c, "get_issue", {
			issue: "OPN-1",
			detail: "full",
		});
		expect(items(again.data, "comments")[0]?.body).toBe("Edited");
		const denied = await call(b.c, "update_comment", {
			comment: theirs.id,
			body: "Mine now",
		});
		expect(denied.isError).toBe(true);
		expect(denied.text).toContain("Solo quien escribió");
		const missing = await call(b.c, "update_comment", {
			comment: "nope",
			body: "x",
		});
		expect(missing.isError).toBe(true);
	});

	it("delete_comment removes an own comment; another author's is forbidden for a token even for an admin", async () => {
		const b = await made(["A"]);
		const own = await call(b.c, "add_comment", {
			issue: "OPN-1",
			body: "Mine",
		});
		const t = await b.r.ana.get<{ id: string }>(
			`/workspaces/${b.r.ws.id}/tasks/OPN-1`,
		);
		const theirs = await createComment(b.r.t.ctx, bea(b), t.body.id, {
			body: "From Bea",
		});
		const denied = await call(b.c, "delete_comment", { comment: theirs.id });
		expect(denied.isError).toBe(true);
		expect(denied.text).toContain("Solo quien");
		const gone = await call(b.c, "delete_comment", {
			comment: own.data.commentId,
		});
		expect(gone.isError, gone.text).toBe(false);
		const full = await call(b.c, "get_issue", {
			issue: "OPN-1",
			detail: "full",
		});
		expect(items(full.data, "comments").map((m) => m.id)).toEqual([theirs.id]);
		expect(
			(await call(b.c, "delete_comment", { comment: own.data.commentId }))
				.isError,
		).toBe(true);
	});

	it("react adds and removes a reaction, and only allowed emojis pass", async () => {
		const b = await made(["A"]);
		const cm = await call(b.c, "add_comment", {
			issue: "OPN-1",
			body: "Hello",
		});
		const on = await call(b.c, "react", {
			comment: cm.data.commentId,
			emoji: "rocket",
		});
		expect(on.isError, on.text).toBe(false);
		expect(JSON.stringify(on.data.reactions)).toContain("rocket");
		const twice = await call(b.c, "react", {
			comment: cm.data.commentId,
			emoji: "rocket",
		});
		expect(twice.isError).toBe(false);
		expect(JSON.stringify(twice.data.reactions)).toContain("rocket");
		const off = await call(b.c, "react", {
			comment: cm.data.commentId,
			emoji: "rocket",
			on: false,
		});
		expect(off.isError, off.text).toBe(false);
		expect(JSON.stringify(off.data.reactions)).not.toContain("rocket");
		const bad = await call(b.c, "react", {
			comment: cm.data.commentId,
			emoji: "poop",
		});
		expect(bad.isError).toBe(true);
		expect(bad.text).toContain("rocket");
		expect(
			(await call(b.c, "react", { comment: "nope", emoji: "heart" })).isError,
		).toBe(true);
	});

	it("create_label and update_label work by name, with a default color and clear errors", async () => {
		const b = await boot();
		const made = await call(b.c, "create_label", { name: "backend" });
		expect(made.isError, made.text).toBe(false);
		expect(made.data).toMatchObject({ name: "backend", color: "gray" });
		const colored = await call(b.c, "create_label", {
			name: "urgent",
			color: "red",
		});
		expect(colored.data.color).toBe("red");
		const dup = await call(b.c, "create_label", { name: "Backend" });
		expect(dup.isError).toBe(true);
		const badColor = await call(b.c, "create_label", {
			name: "x",
			color: "fuchsia",
		});
		expect(badColor.isError).toBe(true);
		expect(badColor.text).toContain("red");
		const renamed = await call(b.c, "update_label", {
			label: "backend",
			name: "api",
			color: "teal",
		});
		expect(renamed.isError, renamed.text).toBe(false);
		expect(renamed.data).toMatchObject({ name: "api", color: "teal" });
		const names = (await listLabels(b.r.t.ctx, b.r.admin, b.r.ws.id)).map(
			(l) => l.name,
		);
		expect(names).toContain("api");
		expect(names).not.toContain("backend");
		const unknown = await call(b.c, "update_label", {
			label: "nothing",
			color: "red",
		});
		expect(unknown.isError).toBe(true);
		expect(unknown.text).toContain("api");
		const nothing = await call(b.c, "update_label", { label: "api" });
		expect(nothing.isError).toBe(true);
	});

	it("a read token does not see the new write tools and is refused if it calls them", async () => {
		const { r } = await boot();
		const tok = await mintToken(r.ana, r.ws.id, { scope: "read" });
		const rc = await r.connect(tok.token, { name: "Solo lectura" });
		const names = (await rc.listTools()).tools.map((t) => t.name);
		for (const n of [
			"move_issue",
			"restore_issue",
			"update_comment",
			"delete_comment",
			"react",
			"create_label",
			"update_label",
			"mark_read",
			"attach_file",
		])
			expect(names, n).not.toContain(n);
		for (const n of ["list_inbox", "get_activity", "get_attachment"])
			expect(names, n).toContain(n);
		const res = await call(rc, "create_label", { name: "x" });
		expect(res.isError).toBe(true);
		expect(
			(
				await call(rc, "attach_file", {
					issue: "OPN-1",
					name: "a.txt",
					text: "x",
				})
			).isError,
		).toBe(true);
		expect((await call(rc, "mark_read", { all: true })).isError).toBe(true);
	});

	it("delete_comment is marked destructive", async () => {
		const { c } = await boot();
		const { tools } = await c.listTools();
		const by = (n: string) => tools.find((t) => t.name === n);
		expect(by("delete_comment")?.annotations?.destructiveHint).toBe(true);
		expect(by("react")?.annotations?.destructiveHint).toBe(false);
	});
});

const bea = (b: { r: { bea: { user: { id: string } } } }) =>
	({ kind: "user", userId: b.r.bea.user.id, via: "web" }) as const;

describe("parity batch 2: inbox, history and attachments", () => {
	async function made(titles: string[] = ["A", "B"]) {
		const b = await boot();
		await call(b.c, "create_issue", {
			issues: titles.map((title) => ({ project: "OPN", title })),
		});
		return b;
	}
	const beaActor = (b: { r: { bea: { user: { id: string } } } }) =>
		({ kind: "user", userId: b.r.bea.user.id, via: "web" }) as const;
	/** Bea assigns tasks to Ana, who reads the inbox through the token. */
	async function notified(b: Awaited<ReturnType<typeof made>>, n: number) {
		for (let i = 0; i < n; i++)
			await createTask(b.r.t.ctx, beaActor(b), {
				projectId: b.r.open.id,
				title: `Notice ${i}`,
				assigneeIds: [b.r.admin.userId],
			});
	}
	const anaInbox = (b: Awaited<ReturnType<typeof made>>) =>
		listNotifications(b.r.t.ctx, b.r.admin, b.r.ws.id, { unread: false });

	it("list_inbox shows unread notices compactly, pages them and can include the read ones", async () => {
		const b = await made();
		await notified(b, 25);
		const first = await call(b.c, "list_inbox", {});
		expect(first.isError, first.text).toBe(false);
		expect(first.data.unread).toBe(25);
		const rows = items(first.data);
		expect(rows.length).toBe(20);
		expect(rows[0]).toMatchObject({ kind: "assigned", by: "bea" });
		expect(rows[0]?.task).toMatch(/^OPN-\d+$/);
		expect(typeof rows[0]?.title).toBe("string");
		expect(typeof rows[0]?.at).toBe("string");
		expect(rows[0]).not.toHaveProperty("workspaceId");
		const next = await call(b.c, "list_inbox", {
			cursor: first.data.nextCursor,
		});
		expect(items(next.data).length).toBe(5);
		expect(next.data.nextCursor).toBeUndefined();
		const bad = await call(b.c, "list_inbox", { cursor: "!!" });
		expect(bad.isError).toBe(true);
		await call(b.c, "mark_read", { all: true });
		expect(items((await call(b.c, "list_inbox", {})).data)).toEqual([]);
		const all = await call(b.c, "list_inbox", { unread_only: false });
		expect(items(all.data).length).toBe(20);
		expect(items(all.data)[0]).toMatchObject({ read: true });
	});

	it("list_inbox shows a `created` notice of a followed project with its task", async () => {
		const b = await made();
		await setSubscription(
			b.r.t.ctx,
			b.r.admin,
			{ type: "project", id: b.r.open.id },
			true,
		);
		const t = await createTask(b.r.t.ctx, beaActor(b), {
			projectId: b.r.open.id,
			title: "New from Bea",
		});
		const res = await call(b.c, "list_inbox", {});
		expect(res.isError, res.text).toBe(false);
		expect(items(res.data)).toEqual([
			{
				id: expect.any(String),
				kind: "created",
				task: t.ref,
				title: "New from Bea",
				by: "bea",
				at: expect.any(String),
			},
		]);
	});

	it("mark_read marks given ids or all, needs exactly one, and ignores ids that are not yours", async () => {
		const b = await made();
		await notified(b, 3);
		await createTask(b.r.t.ctx, b.r.admin, {
			projectId: b.r.open.id,
			title: "For Bea",
			assigneeIds: [b.r.bea.user.id],
		});
		const mine = (await anaInbox(b)).items.map((n) => n.id);
		const beas = (
			await listNotifications(b.r.t.ctx, beaActor(b), b.r.ws.id, {})
		).items.map((n) => n.id);
		expect(beas.length).toBe(1);
		const one = await call(b.c, "mark_read", {
			ids: [mine[0], beas[0], "does-not-exist"],
		});
		expect(one.isError, one.text).toBe(false);
		expect(one.data.unread).toBe(2);
		// Bea's notice is untouched and nothing tells Ana it exists.
		expect(one.text).not.toContain(beas[0] as string);
		const theirs = await listNotifications(b.r.t.ctx, beaActor(b), b.r.ws.id, {
			unread: true,
		});
		expect(theirs.unread).toBe(1);
		const onlyForeign = await call(b.c, "mark_read", { ids: [beas[0]] });
		const ghost = await call(b.c, "mark_read", { ids: ["does-not-exist"] });
		expect(onlyForeign.isError).toBe(false);
		expect(onlyForeign.data).toEqual(ghost.data);
		const none = await call(b.c, "mark_read", {});
		expect(none.isError).toBe(true);
		const both = await call(b.c, "mark_read", { ids: [mine[1]], all: true });
		expect(both.isError).toBe(true);
		const tooMany = await call(b.c, "mark_read", {
			ids: Array.from({ length: 51 }, (_, i) => `x${i}`),
		});
		expect(tooMany.isError).toBe(true);
		const all = await call(b.c, "mark_read", { all: true });
		expect(all.data.unread).toBe(0);
	});

	it("get_activity returns the whole history, comments and changes, paged and compact", async () => {
		const b = await made(["A"]);
		await call(b.c, "update_issue", { issue: "OPN-1", priority: "high" });
		for (let i = 0; i < 4; i++)
			await call(b.c, "add_comment", { issue: "OPN-1", body: `Note ${i}` });
		const all = await call(b.c, "get_activity", { issue: "OPN-1" });
		expect(all.isError, all.text).toBe(false);
		const rows = items(all.data);
		expect(rows.filter((r) => r.type === "comment").length).toBe(4);
		expect(rows[0]).toMatchObject({
			type: "comment",
			body: "Note 3",
			by: "Ana",
		});
		const change = rows.find((r) => r.kind === "priority");
		expect(change).toMatchObject({ type: "event", by: "Ana" });
		expect(typeof change?.id).toBe("string");
		expect(rows.find((r) => r.kind === "created")).toBeTruthy();
		expect(JSON.stringify(rows)).not.toContain("authorId");
		const seen: unknown[] = [];
		let cursor: unknown;
		for (let i = 0; i < 20; i++) {
			const page = await call(b.c, "get_activity", {
				issue: "OPN-1",
				...(cursor ? { cursor } : {}),
			});
			seen.push(...items(page.data).map((r) => r.id));
			cursor = page.data.nextCursor;
			if (!cursor) break;
		}
		expect(seen).toEqual(rows.map((r) => r.id));
		expect((await call(b.c, "get_activity", { issue: "OPN-99" })).isError).toBe(
			true,
		);
		const beaTok = await mintToken(b.r.bea.client, b.r.ws.id);
		const bc = await b.r.connect(beaTok.token, { name: "Bea" });
		const secret = await call(bc, "get_activity", {
			issue: `SEC-${b.r.secretTask.number}`,
		});
		expect(secret.isError).toBe(true);
		expect(secret.text).not.toContain("Classified");
	});

	const asText = (s: string) => Buffer.from(s).toString("base64");

	it("attach_file stores text or base64, shows up in the history and in get_issue, and get_attachment reads it", async () => {
		const b = await made(["A"]);
		const t = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "build.log",
			text: "lïnë 1\nlïnë 2",
		});
		expect(t.isError, t.text).toBe(false);
		expect(t.data).toMatchObject({ name: "build.log", size: 17 });
		const id = t.data.id as string;
		const got = await call(b.c, "get_attachment", { attachment: id });
		expect(got.isError, got.text).toBe(false);
		expect(got.data).toMatchObject({
			name: "build.log",
			text: "lïnë 1\nlïnë 2",
		});
		// The test clock stands still: without a tick both files share createdAt
		// and their order would fall to their random ids.
		b.r.t.ctx.advance(1);
		const csv = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "data.csv",
			base64: asText("a,b\n1,2"),
		});
		expect(csv.isError, csv.text).toBe(false);
		const csvBack = await call(b.c, "get_attachment", {
			attachment: csv.data.id,
		});
		expect(csvBack.data.text).toBe("a,b\n1,2");
		const issue = await call(b.c, "get_issue", { issue: "OPN-1" });
		const listed = issue.data.attachments as Item[];
		expect(listed.map((a) => a.id)).toEqual([id, csv.data.id]);
		expect(listed[0]).toEqual({
			id,
			name: "build.log",
			size: 17,
			contentType: "text/plain",
		});
		expect(listed[1]).toMatchObject({
			name: "data.csv",
			contentType: "text/csv",
		});
		const feed = await call(b.c, "get_activity", { issue: "OPN-1" });
		expect(
			items(feed.data).filter((r) => r.kind === "attachment_added").length,
		).toBe(2);
	});

	it("attach_file refuses both or neither of text and base64, bad base64, empty and more than 1 MiB", async () => {
		const b = await made(["A"]);
		const both = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "a.txt",
			text: "x",
			base64: "eA==",
		});
		expect(both.isError).toBe(true);
		expect(both.text).toContain("text");
		const neither = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "a.txt",
		});
		expect(neither.isError).toBe(true);
		for (const bad of ["***", "abc", "eA=", "e A==x", "eA==eA=="]) {
			const r = await call(b.c, "attach_file", {
				issue: "OPN-1",
				name: "a.bin",
				base64: bad,
			});
			expect(r.isError, bad).toBe(true);
			expect(r.text, bad).toContain("base64");
		}
		const empty = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "a.txt",
			text: "",
		});
		expect(empty.isError).toBe(true);
		const max = 1024 * 1024;
		const ok = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "big.bin",
			base64: Buffer.alloc(max, 1).toString("base64"),
		});
		expect(ok.isError, ok.text.slice(0, 200)).toBe(false);
		expect(ok.data.size).toBe(max);
		const over = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "huge.bin",
			base64: Buffer.alloc(max + 1, 1).toString("base64"),
		});
		expect(over.isError).toBe(true);
		expect(over.text).toContain("1 MiB");
		const overText = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "huge.txt",
			text: "é".repeat(max / 2 + 1),
		});
		expect(overText.isError).toBe(true);
		const none = await call(b.c, "attach_file", {
			issue: "OPN-99",
			name: "a.txt",
			text: "x",
		});
		expect(none.isError).toBe(true);
	});

	it("get_attachment never returns bytes: a binary file, a big text or an image gives name, type, size and URL", async () => {
		const b = await made(["A"]);
		const png = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
			"base64",
		);
		const bin = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "photo.png",
			base64: png.toString("base64"),
		});
		expect(bin.isError, bin.text).toBe(false);
		const res = await call(b.c, "get_attachment", { attachment: bin.data.id });
		expect(res.isError, res.text).toBe(false);
		expect(res.data).toMatchObject({
			name: "photo.png",
			contentType: "image/png",
			size: png.length,
		});
		expect(res.data).not.toHaveProperty("text");
		expect(res.data).not.toHaveProperty("base64");
		expect(res.data.url).toBe(
			`${b.r.t.ctx.publicUrl}/api/v1/attachments/${bin.data.id}/content`,
		);
		expect(res.text).not.toContain(png.toString("base64"));
		const exe = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "x.bin",
			base64: Buffer.from([0, 1, 2, 255, 254]).toString("base64"),
		});
		const exeBack = await call(b.c, "get_attachment", {
			attachment: exe.data.id,
		});
		expect(exeBack.data).toMatchObject({
			contentType: "application/octet-stream",
		});
		expect(exeBack.data).not.toHaveProperty("text");
		const big = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "big.txt",
			text: "a".repeat(10_001),
		});
		const bigBack = await call(b.c, "get_attachment", {
			attachment: big.data.id,
		});
		expect(bigBack.data).not.toHaveProperty("text");
		expect(bigBack.data).toMatchObject({ size: 10_001 });
		expect(bigBack.data.url).toContain(big.data.id as string);
		const edge = await call(b.c, "attach_file", {
			issue: "OPN-1",
			name: "justo.md",
			text: "b".repeat(10_000),
		});
		const edgeBack = await call(b.c, "get_attachment", {
			attachment: edge.data.id,
		});
		expect((edgeBack.data.text as string).length).toBe(10_000);
		const missing = await call(b.c, "get_attachment", { attachment: "nope" });
		expect(missing.isError).toBe(true);
	});

	it("get_attachment and attach_file keep permission before existence", async () => {
		const b = await made(["A"]);
		const sec = await createTask(b.r.t.ctx, b.r.admin, {
			projectId: b.r.secret.id,
			title: "With an attachment",
		});
		const { addAttachment } = await import("@ocicat/core");
		const att = await addAttachment(
			b.r.t.ctx,
			b.r.admin,
			sec.id,
			{ name: "s.txt", contentType: "text/plain" },
			new TextEncoder().encode("secret"),
		);
		const beaTok = await mintToken(b.r.bea.client, b.r.ws.id);
		const bc = await b.r.connect(beaTok.token, { name: "Bea" });
		const res = await call(bc, "get_attachment", { attachment: att.id });
		expect(res.isError).toBe(true);
		expect(res.text).not.toContain("secret");
		const write = await call(bc, "attach_file", {
			issue: `SEC-${sec.number}`,
			name: "a.txt",
			text: "x",
		});
		expect(write.isError).toBe(true);
	});
});

describe("planning: cycles, milestones and /plan-cycle's tools", () => {
	// The test clock starts on 2026-01-01 (UTC) and OPN's cycles last 2 weeks.
	async function planned() {
		const b = await boot();
		const made = await call(b.c, "create_cycle", { project: "OPN" });
		return { ...b, made };
	}
	const create = (c: Parameters<typeof call>[0], title: string, extra = {}) =>
		call(c, "create_issue", {
			issues: [{ project: "OPN", title, ...extra }],
		});

	it("create_cycle without dates starts today, then goes after the last one", async () => {
		const { c, made } = await planned();
		expect(made.isError).toBe(false);
		expect(made.data.cycle).toMatchObject({
			number: 1,
			start: "2026-01-01",
			end: "2026-01-14",
			state: "active",
		});
		const second = await call(c, "create_cycle", {
			project: "OPN",
			name: "Sprint Ñandú",
		});
		expect(second.data.cycle).toMatchObject({
			number: 2,
			name: "Sprint Ñandú",
			start: "2026-01-15",
			end: "2026-01-28",
			state: "upcoming",
		});
		const clash = await call(c, "create_cycle", {
			project: "OPN",
			start: "2026-01-10",
			end: "2026-01-20",
		});
		expect(clash.isError).toBe(true);
		expect(clash.text).toContain("Ciclo 1");
	});

	it("get_cycle defaults to the current cycle and reads it by relative ref, number and name", async () => {
		const { c } = await planned();
		await call(c, "create_cycle", { project: "OPN", name: "Sprint Ñandú" });
		const cur = await call(c, "get_cycle", { project: "OPN" });
		expect(cur.data.cycle).toMatchObject({ number: 1, state: "active" });
		expect(cur.data.progress).toMatchObject({ percent: 0 });
		for (const ref of ["next", "2", "sprint nandu", "SPRINT ÑANDÚ"])
			expect(
				(await call(c, "get_cycle", { project: "OPN", cycle: ref })).data.cycle,
				ref,
			).toMatchObject({ number: 2 });
	});

	it("an unknown or missing cycle fails listing the valid ones", async () => {
		const { c } = await planned();
		const bad = await call(c, "get_cycle", {
			project: "OPN",
			cycle: "Sprint 9",
		});
		expect(bad.isError).toBe(true);
		expect(bad.text).toContain("Valores válidos");
		expect(bad.text).toContain("1");
		const none = await call(c, "get_cycle", {
			project: "OPN",
			cycle: "previous",
		});
		expect(none.isError).toBe(true);
		expect(none.text).toContain("Valores válidos");
		const next = await call(c, "get_cycle", { project: "OPN", cycle: "next" });
		expect(next.isError).toBe(true);
		expect(next.text).toContain("create_cycle");
	});

	it("tasks join a cycle by ref on create, update and bulk_update, and show it", async () => {
		const { c } = await planned();
		await call(c, "create_cycle", { project: "OPN" });
		const made = await create(c, "One", { cycle: "current" });
		expect(made.isError).toBe(false);
		expect(items(made.data, "created")[0]?.cycle).toBe(1);
		await create(c, "Two");
		const up = await call(c, "update_issue", { issue: "OPN-2", cycle: "next" });
		expect(up.data.cycle).toBe(2);
		const bulk = await call(c, "bulk_update", {
			issues: ["OPN-1", "OPN-2"],
			changes: { cycle: "2" },
		});
		expect(bulk.isError).toBe(false);
		const cyc = await call(c, "get_cycle", { project: "OPN", cycle: "next" });
		expect(items(cyc.data, "tasks").map((t) => t.ref)).toEqual([
			"OPN-1",
			"OPN-2",
		]);
		expect(
			(cyc.data.progress as { tasks: { unstarted: number } }).tasks.unstarted,
		).toBe(2);
		const out = await call(c, "update_issue", {
			issue: "OPN-1",
			cycle: "none",
		});
		expect(out.data.cycle).toBeUndefined();
		const bad = await call(c, "update_issue", { issue: "OPN-1", cycle: "9" });
		expect(bad.isError).toBe(true);
		expect(bad.text).toContain("Valores válidos");
	});

	it("search_issues filters by current, backlog, none and by number", async () => {
		const { c } = await planned();
		await call(c, "create_cycle", { project: "OPN" });
		await create(c, "In a cycle", { cycle: "current" });
		await create(c, "No cycle");
		await create(c, "Next", { cycle: "next" });
		const refs = async (cycle: string) =>
			items(
				await call(c, "search_issues", { project: "OPN", cycle }).then(
					(r) => r.data,
				),
			)
				.map((t) => t.ref as string)
				.sort();
		expect(await refs("current")).toEqual(["OPN-1"]);
		expect(await refs("none")).toEqual(["OPN-2"]);
		expect(await refs("backlog")).toEqual(["OPN-2"]);
		expect(await refs("next")).toEqual(["OPN-3"]);
		expect(await refs("2")).toEqual(["OPN-3"]);
		const noProject = await call(c, "search_issues", { cycle: "next" });
		expect(noProject.isError).toBe(true);
		expect(noProject.text).toContain("proyecto");
	});

	it("update_cycle renames, moves dates and closes, carrying open tasks on", async () => {
		const { c } = await planned();
		await call(c, "create_cycle", { project: "OPN" });
		await create(c, "Open task", { cycle: "current" });
		const renamed = await call(c, "update_cycle", {
			project: "OPN",
			cycle: "current",
			name: "Kickoff",
		});
		expect(renamed.data.cycle).toMatchObject({ number: 1, name: "Kickoff" });
		const empty = await call(c, "update_cycle", { project: "OPN", cycle: "1" });
		expect(empty.isError).toBe(true);
		const closed = await call(c, "update_cycle", {
			project: "OPN",
			cycle: "kickoff",
			close: true,
		});
		expect(closed.isError).toBe(false);
		expect(closed.data.cycle).toMatchObject({ number: 1, state: "closed" });
		expect(closed.data.summary).toMatchObject({ carried: 1 });
		const again = await call(c, "update_cycle", {
			project: "OPN",
			cycle: "1",
			close: true,
		});
		expect(again.isError).toBe(true);
		const prev = await call(c, "get_cycle", {
			project: "OPN",
			cycle: "previous",
		});
		expect(prev.data.cycle).toMatchObject({ number: 1, state: "closed" });
	});

	it("milestones: create, update, close, and tasks join them by name", async () => {
		const { c } = await boot();
		const m = await call(c, "create_milestone", {
			name: "Launch",
			description: "Public release",
			target: "2026-03-30",
		});
		expect(m.isError).toBe(false);
		expect(m.data.milestone).toMatchObject({
			name: "Launch",
			target: "2026-03-30",
		});
		const dup = await call(c, "create_milestone", { name: "launch" });
		expect(dup.isError).toBe(true);
		const made = await create(c, "With a milestone", { milestone: "LAUNCH" });
		expect(items(made.data, "created")[0]?.milestone).toBe("Launch");
		await create(c, "No milestone");
		const found = await call(c, "search_issues", {
			project: "OPN",
			milestone: "launch",
		});
		expect(items(found.data).map((t) => t.ref)).toEqual(["OPN-1"]);
		const none = await call(c, "search_issues", {
			project: "OPN",
			milestone: "none",
		});
		expect(items(none.data).map((t) => t.ref)).toEqual(["OPN-2"]);
		const bad = await call(c, "update_issue", {
			issue: "OPN-2",
			milestone: "Beta",
		});
		expect(bad.isError).toBe(true);
		expect(bad.text).toContain("Launch");
		const moved = await call(c, "update_milestone", {
			milestone: "Launch",
			name: "Release",
			target: null,
		});
		expect(moved.data.milestone).toMatchObject({ name: "Release" });
		expect((moved.data.milestone as Item).target).toBeUndefined();
		const closed = await call(c, "update_milestone", {
			milestone: "release",
			closed: true,
		});
		expect(closed.data.milestone).toMatchObject({ closed: true });
		const reopened = await call(c, "update_milestone", {
			milestone: "release",
			closed: false,
		});
		expect((reopened.data.milestone as Item).closed).toBeUndefined();
		const cleared = await call(c, "bulk_update", {
			issues: ["OPN-1"],
			changes: { milestone: "none" },
		});
		expect(cleared.isError).toBe(false);
		expect(
			(await call(c, "get_issue", { issue: "OPN-1" })).data.milestone,
		).toBeUndefined();
	});

	it("get_context shows the cycles of a project and the open milestones of the workspace", async () => {
		const { c } = await planned();
		await call(c, "create_cycle", { project: "OPN" });
		await call(c, "create_milestone", {
			name: "Launch",
			target: "2026-03-30",
		});
		await call(c, "create_milestone", { name: "Closed" });
		await call(c, "update_milestone", { milestone: "Closed", closed: true });
		const project = await call(c, "get_context", { project: "OPN" });
		expect(project.data.cycle).toMatchObject({
			current: { number: 1, end: "2026-01-14", percent: 0 },
			next: { number: 2, start: "2026-01-15" },
		});
		// Cycles were made by the agent while they are off in the project: it is told so.
		expect(project.data.cyclesEnabled).toBe(false);
		const ws = await call(c, "get_context");
		expect(ws.data.milestones).toEqual([
			{ name: "Launch", target: "2026-03-30", percent: 0 },
		]);
	});

	it("get_context says whether cycles are on in the project", async () => {
		const { r, c } = await boot();
		const off = await call(c, "get_context", { project: "OPN" });
		expect(off.data.cyclesEnabled).toBe(false);
		await updateProject(r.t.ctx, r.admin, r.open.id, { cyclesEnabled: true });
		const on = await call(c, "get_context", { project: "OPN" });
		expect(on.data.cyclesEnabled).toBe(true);
	});

	it("a guest's token gets not_found for milestones and sees none in any output", async () => {
		const { r, c } = await boot();
		await call(c, "create_milestone", { name: "Launch" });
		// A guest can only hold read tokens, so the write tools are not even offered.
		const tok = await mintToken(r.gus.client, r.ws.id, { scope: "read" });
		const g = await r.connect(tok.token);
		const offered = (await g.listTools()).tools.map((t) => t.name);
		expect(offered).not.toContain("create_milestone");
		expect(offered).not.toContain("update_milestone");
		for (const [name, args] of [
			["search_issues", { milestone: "Launch" }],
			["search_issues", { milestone: "none" }],
		] as const) {
			const res = await call(g, name, args);
			expect(res.isError, name).toBe(true);
			expect(res.text, name).not.toContain("Launch");
			expect(res.text, name).toMatch(/hito|milestone/i);
		}
		const ctxOut = await call(g, "get_context");
		expect(ctxOut.isError).toBe(false);
		expect(ctxOut.data.milestones).toBeUndefined();
		expect(ctxOut.text).not.toContain("Launch");
	});

	it("a read token reads cycles but cannot create or close them", async () => {
		const { r } = await planned();
		const tok = await mintToken(r.ana, r.ws.id, { scope: "read" });
		const ro = await r.connect(tok.token);
		const names = (await ro.listTools()).tools.map((t) => t.name);
		expect(names).toContain("get_cycle");
		for (const n of [
			"create_cycle",
			"update_cycle",
			"create_milestone",
			"update_milestone",
		])
			expect(names).not.toContain(n);
		expect((await call(ro, "get_cycle", { project: "OPN" })).isError).toBe(
			false,
		);
	});

	it("today is the server's OCICAT_TIMEZONE day, not plain UTC", async () => {
		// 2026-01-01T00:00Z is still 2025-12-31 in Pago Pago (UTC-11).
		const r = await bootMcp({ timeZone: "Pacific/Pago_Pago" });
		const tok = await mintToken(r.ana, r.ws.id);
		const c = await r.connect(tok.token);
		const made = await call(c, "create_cycle", { project: "OPN" });
		expect(made.data.cycle).toMatchObject({
			start: "2025-12-31",
			end: "2026-01-13",
			state: "active",
		});
	});
});

describe("WIP limits over MCP", () => {
	it("list_projects full and get_context show wip per status", async () => {
		const { c, r, statuses } = await boot();
		const doing = statuses[1];
		await updateStatus(r.t.ctx, r.admin, doing?.id as string, { wipLimit: 2 });
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "One", status: doing?.name }],
		});
		const full = await call(c, "list_projects", { detail: "full" });
		const opn = items(full.data, "projects").find((p) => p.key === "OPN");
		expect(opn?.statuses).toContain(
			`${doing?.name} (${doing?.category}) wip 1/2`,
		);
		const ctxOut = await call(c, "get_context", { project: "OPN" });
		expect(ctxOut.data.statuses).toContainEqual({
			name: doing?.name,
			category: doing?.category,
			wip: { count: 1, limit: 2 },
		});
	});

	it("create_issue, update_issue, move_issue and bulk_update surface an Aviso line", async () => {
		const { c, r, statuses } = await boot();
		const doing = statuses[1];
		await updateStatus(r.t.ctx, r.admin, doing?.id as string, { wipLimit: 1 });
		const made = await call(c, "create_issue", {
			issues: [
				{ project: "OPN", title: "A", status: doing?.name },
				{ project: "OPN", title: "B", status: doing?.name },
				{ project: "OPN", title: "C" },
			],
		});
		expect(made.isError, made.text).toBe(false);
		const lines = made.data.warnings as string[];
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(/^Aviso: /);
		expect(lines[0]).toContain(doing?.name as string);
		expect(lines[0]).toContain("2");
		const refs = items(made.data, "created").map((t) => t.ref as string);
		const upd = await call(c, "update_issue", {
			issue: refs[2],
			status: doing?.name,
		});
		expect((upd.data.warnings as string[])[0]).toMatch(/^Aviso: /);
		const plain = await call(c, "update_issue", {
			issue: refs[2],
			title: "C2",
		});
		expect(plain.data.warnings).toBeUndefined();
		const todo = statuses[0]?.name;
		await call(c, "update_issue", { issue: refs[2], status: todo });
		const mv = await call(c, "move_issue", {
			issue: refs[2],
			status: doing?.name,
		});
		expect((mv.data.warnings as string[])[0]).toMatch(/^Aviso: /);
		const same = await call(c, "move_issue", {
			issue: refs[2],
			position: "top",
		});
		expect(same.data.warnings).toBeUndefined();
		await call(c, "update_issue", { issue: refs[2], status: todo });
		const bulk = await call(c, "bulk_update", {
			issues: [refs[2], refs[1]],
			changes: { status: doing?.name },
		});
		expect(bulk.isError, bulk.text).toBe(false);
		expect(bulk.data.warnings as string[]).toHaveLength(1);
	});
});
