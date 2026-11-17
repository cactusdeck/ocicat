import { MCP_PROMPT_ARGS } from "@cactusdeck/pulso-shared";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const user = (text: string) => ({
	messages: [
		{ role: "user" as const, content: { type: "text" as const, text } },
	],
});

/** `/triage` and `/standup` (spec 7.3). `/plan-cycle` plans the next cycle. */
export function registerPrompts(server: McpServer): void {
	server.registerPrompt(
		"triage",
		{
			description:
				"Sort out new work: set priority, labels and an owner for tasks that have none.",
			argsSchema: MCP_PROMPT_ARGS.triage,
		},
		({ project }) =>
			user(
				[
					`Triage ${project ? `project ${project}` : "my projects"}.`,
					"1. Call get_context to learn the statuses, labels and agent instructions.",
					'2. Call search_issues for tasks with status "unstarted", newest first; skip any that already have an assignee and a priority.',
					"3. For each task, read it with get_issue and decide a priority, labels and, if it is clear, an assignee.",
					"4. Show me the proposed changes as a short list (ref, change, reason) and wait for my go-ahead.",
					"5. Apply them with update_issue, or bulk_update when several tasks get the same change.",
				].join("\n"),
			),
	);
	server.registerPrompt(
		"standup",
		{
			description:
				"Summarize what I finished, what I am doing and what is blocked.",
			argsSchema: MCP_PROMPT_ARGS.standup,
		},
		({ project }) =>
			user(
				[
					`Write my standup${project ? ` for project ${project}` : ""}.`,
					'1. Call my_queue for what is assigned to me; the tasks in a "started" status are in progress.',
					'2. Call search_issues with assignee "me" and status "done" for what I finished recently.',
					"3. Check get_issue on anything in progress that has relations to see what is blocked.",
					"4. Answer in three short lists: Done, Doing, Blocked. Use task references like PUL-12, one line each.",
				].join("\n"),
			),
	);
	server.registerPrompt(
		"plan-cycle",
		{
			description:
				"Plan the next cycle: propose what to pull from the backlog and, once confirmed, move it.",
			argsSchema: MCP_PROMPT_ARGS["plan-cycle"],
		},
		({ project }) =>
			user(
				[
					`Plan the next cycle of project ${project}.`,
					"1. Call get_context for the project to see the current and next cycle and the agent instructions. If cyclesEnabled is false, tell me cycles are off in this project and ask before planning one.",
					'2. Call get_cycle with cycle "next" to see what it already holds (create_cycle if there is none).',
					'3. Call search_issues with project, cycle "backlog" and sort "rank" for the candidates in the backlog\'s own order (the team keeps the most important on top).',
					"4. Propose a short list (ref, title, priority, estimate, reason) that fits the cycle and wait for my confirmation.",
					'5. After I confirm, apply it with bulk_update changes {"cycle":"next"} and report what moved.',
				].join("\n"),
			),
	);
}
