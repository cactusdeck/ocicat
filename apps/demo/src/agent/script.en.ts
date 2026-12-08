import type { Script } from "./script";

export const SCRIPT_EN: Script = [
	{
		kind: "person",
		text: "Look at the current cycle of the website and add the launch tasks we are missing.",
	},
	{
		kind: "assistant",
		text: "I'll start with what the current cycle already has.",
	},
	{
		kind: "call",
		tool: "search_issues",
		args: { project: "WEB", cycle: "current", limit: 20 },
	},
	{
		kind: "assistant",
		text: "The cycle has {total} tasks. None of them covers counting visits, the sitemap or the announcement, so I'll create those three.",
	},
	{
		kind: "call",
		tool: "create_issue",
		args: {
			issues: [
				{
					project: "WEB",
					title: "Set up visit counts without cookies",
					priority: "high",
					cycle: "current",
				},
				{
					project: "WEB",
					title: "Publish the sitemap and check indexing",
					priority: "medium",
					cycle: "current",
				},
				{
					project: "WEB",
					title: "Write the launch announcement",
					priority: "medium",
					cycle: "current",
				},
			],
		},
	},
	{
		kind: "assistant",
		text: "Created {ref1}, {ref2} and {ref3}. Bruno takes the two technical ones and Ana the announcement.",
	},
	{
		kind: "call",
		tool: "update_issue",
		args: { issue: "{ref1}", addAssignees: ["bruno@example.com"] },
	},
	{
		kind: "call",
		tool: "update_issue",
		args: { issue: "{ref2}", addAssignees: ["bruno@example.com"] },
	},
	{
		kind: "call",
		tool: "update_issue",
		args: { issue: "{ref3}", addAssignees: ["ana@example.com"] },
	},
	{
		kind: "assistant",
		text: "We need numbers from before the launch, so {ref1} starts now.",
	},
	{
		kind: "call",
		tool: "move_issue",
		args: { issue: "{ref1}", status: "{started}", position: "top" },
	},
	{
		kind: "call",
		tool: "add_comment",
		args: {
			issue: "{ref1}",
			body: "Write down this week's visits before the launch, so we have something to compare with.",
		},
	},
	{
		kind: "assistant",
		text: "Done: three tasks created and assigned, and {ref1} is in “{started}” with a note.",
	},
];
