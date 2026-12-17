import type { LiveEvent, TaskEventDTO } from "@ocicat/shared";
import { act, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { showActivity } from "../../testing/activityTab";
import {
	makeEvent,
	makeMember,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import { makeFakeTaskLink } from "../../testing/integrationHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const TASK = "/w/acme/t/PUL-1";

const links = () => [
	makeFakeTaskLink(),
	makeFakeTaskLink({
		id: "l2",
		number: 13,
		title: "New home screen",
		state: "merged",
		author: "hubot",
		url: "https://github.com/acme/web/pull/13",
		createdAt: 1_700_000_000_001,
	}),
	makeFakeTaskLink({
		id: "l3",
		number: 14,
		title: "Discarded attempt",
		state: "closed",
		url: "https://github.com/acme/web/pull/14",
		createdAt: 1_700_000_000_002,
	}),
	makeFakeTaskLink({
		id: "l4",
		kind: "commit",
		number: null,
		sha: "abc1234",
		title: "Fixes the button",
		state: "merged",
		author: "Mona",
		url: "https://github.com/acme/web/commit/abc1234",
		createdAt: 1_700_000_000_003,
	}),
];

/** The task page on its «Actividad» tab, where the history is. */
const open = async (db: Partial<FakeDb> = {}, locale?: "en") => {
	const result = await renderApp(TASK, {
		db: {
			tasks: [makeTask({ number: 1, title: "With links" })],
			...db,
		},
		...(locale ? { locale } : {}),
	});
	await showActivity();
	return result;
};

const section = async () => {
	const heading = await screen.findByRole("heading", {
		level: 2,
		name: "Desarrollo",
	});
	const box = heading.closest("section");
	if (!box) throw new Error("no section");
	return within(box);
};
const itemOf = (box: ReturnType<typeof within>, title: string) => {
	const li = box.getByRole("link", { name: new RegExp(title) }).closest("li");
	if (!li) throw new Error(`no item for ${title}`);
	return within(li);
};

/** A move GitHub made: the system actor named "GitHub", with the pull request that caused it. */
const githubMove = (over: Partial<TaskEventDTO> = {}) =>
	makeEvent({
		id: "e000020",
		actorId: null,
		via: "system",
		clientName: "GitHub",
		kind: "status",
		data: {
			from: "p1-s1",
			to: "p1-s2",
			fromName: "Por hacer",
			toName: "En curso",
			source: { provider: "github", kind: "pr", repo: "acme/web", number: 12 },
		},
		...over,
	});

describe("the Desarrollo section", () => {
	it("is not there while nothing is linked", async () => {
		await open();
		await screen.findByRole("heading", { level: 1, name: "With links" });
		await screen.findByRole("heading", { level: 2, name: "Actividad" });
		expect(
			screen.queryByRole("heading", { name: "Desarrollo" }),
		).not.toBeInTheDocument();
	});

	it("lists each pull request and commit: state in words, repository, number, title, author and a safe outside link", async () => {
		await open({ taskLinks: links() });
		const box = await section();
		expect(box.getAllByRole("listitem")).toHaveLength(4);

		const open12 = itemOf(box, "Fix the sign-in");
		expect(open12.getByText("Abierta")).toBeInTheDocument();
		expect(open12.getByText("acme/web#12")).toBeInTheDocument();
		expect(open12.getByText(/octocat/)).toBeInTheDocument();
		const link = open12.getByRole("link", {
			name: /Fix the sign-in/,
		});
		expect(link).toHaveAttribute("href", "https://github.com/acme/web/pull/12");
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", "noopener noreferrer");
		expect(link).toHaveAccessibleName(/se abre en una pestaña nueva/);

		expect(
			itemOf(box, "New home screen").getByText("Fusionada"),
		).toBeInTheDocument();
		expect(
			itemOf(box, "Discarded attempt").getByText("Cerrada"),
		).toBeInTheDocument();
		const commit = itemOf(box, "Fixes the button");
		expect(commit.getByText("En la rama principal")).toBeInTheDocument();
		expect(commit.getByText("acme/web@abc1234")).toBeInTheDocument();
		expect(commit.getByText(/Mona/)).toBeInTheDocument();
	});

	it("never makes a link of an address that is not https", async () => {
		await open({
			taskLinks: [makeFakeTaskLink({ url: "javascript:alert(1)" })],
		});
		const box = await section();
		expect(box.queryByRole("link")).toBeNull();
		expect(box.getByText("Fix the sign-in")).toBeInTheDocument();
	});

	it("is in the side panel too", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: [makeTask({ number: 1, title: "With links" })],
				taskLinks: links(),
			},
		});
		await user.click(await screen.findByRole("link", { name: "With links" }));
		const dialog = await screen.findByRole("dialog");
		expect(
			await within(dialog).findByRole("heading", { name: "Desarrollo" }),
		).toBeInTheDocument();
		expect(
			within(dialog).getByRole("link", { name: /New home screen/ }),
		).toBeInTheDocument();
	});

	it("appears live when GitHub links a pull request", async () => {
		const rt = installRealtime();
		const { db } = await open();
		await screen.findByRole("heading", { level: 2, name: "Actividad" });
		expect(screen.queryByRole("heading", { name: "Desarrollo" })).toBeNull();
		db.taskLinks.push(makeFakeTaskLink());
		const updated: LiveEvent = {
			type: "task",
			op: "updated",
			workspaceId: "w1",
			projectId: "p1",
			taskId: "t1",
			ref: "PUL-1",
			actorId: null,
			at: Date.now(),
		};
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event(updated);
		});
		const box = await section();
		expect(
			box.getByRole("link", { name: /Fix the sign-in/ }),
		).toBeInTheDocument();
	});
});

describe("GitHub in the history", () => {
	it("names GitHub, not Ocicat, and the pull request that moved the task", async () => {
		await open({ events: [githubMove()] });
		expect(
			await screen.findByText("GitHub movió la tarea a En curso por la PR #12"),
		).toBeInTheDocument();
		expect(screen.queryByText(/^Ocicat /)).not.toBeInTheDocument();
	});

	it("says what was linked, and when a link changed state", async () => {
		await open({
			taskLinks: links(),
			events: [
				makeEvent({
					id: "e000021",
					actorId: null,
					via: "system",
					clientName: "GitHub",
					kind: "link_added",
					data: {
						linkId: "l1",
						kind: "pr",
						repo: "acme/web",
						number: 12,
						sha: null,
						title: "Fix the sign-in",
						state: "open",
					},
				}),
				makeEvent({
					id: "e000022",
					actorId: null,
					via: "system",
					clientName: "GitHub",
					kind: "link_added",
					data: {
						linkId: "l4",
						kind: "commit",
						repo: "acme/web",
						number: null,
						sha: "abc1234",
						title: "Fixes the button",
						state: "merged",
					},
					createdAt: 1_700_000_000_001,
				}),
				makeEvent({
					id: "e000023",
					actorId: null,
					via: "system",
					clientName: "GitHub",
					kind: "link_state",
					data: { linkId: "l2", from: "open", to: "merged" },
					createdAt: 1_700_000_000_002,
				}),
			],
		});
		expect(
			await screen.findByText(
				"GitHub enlazó la PR acme/web#12: Fix the sign-in",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"GitHub enlazó el commit acme/web@abc1234: Fixes the button",
			),
		).toBeInTheDocument();
		// No repository in the data: the link is found among the task's own.
		expect(
			screen.getByText(
				"GitHub cambió el estado de la PR acme/web#13 a «Fusionada»",
			),
		).toBeInTheDocument();
	});

	it("reads well for a state change of a link it cannot name, and says when a move had nowhere to go", async () => {
		await open({
			events: [
				makeEvent({
					id: "e000024",
					actorId: null,
					via: "system",
					clientName: "GitHub",
					kind: "link_state",
					data: { linkId: "gone", from: "open", to: "closed" },
				}),
				makeEvent({
					id: "e000025",
					actorId: null,
					via: "system",
					clientName: "GitHub",
					kind: "link_state",
					data: {
						linkId: "gone2",
						repo: "acme/api",
						from: "open",
						to: "merged",
						moveSkipped: "no_status",
					},
					createdAt: 1_700_000_000_001,
				}),
				makeEvent({
					id: "e000026",
					actorId: null,
					via: "system",
					clientName: "GitHub",
					kind: "link_added",
					data: {
						linkId: "l9",
						kind: "pr",
						repo: "acme/web",
						number: 15,
						sha: null,
						title: "Draft",
						state: "open",
						moveSkipped: "no_status",
					},
					createdAt: 1_700_000_000_002,
				}),
			],
		});
		const unnamed = await screen.findByText(
			"GitHub cambió el estado de un enlace a «Cerrada»",
		);
		expect(unnamed.textContent).not.toMatch(/ {2}/);
		expect(
			screen.getByText(
				"GitHub cambió el estado de un enlace de acme/api a «Fusionada» · no movió la tarea: el proyecto no tiene ningún estado «Hecho»",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"GitHub enlazó la PR acme/web#15: Draft · no movió la tarea: el proyecto no tiene ningún estado «En curso»",
			),
		).toBeInTheDocument();
	});
});

describe("undoing what GitHub moved", () => {
	const undoCalls = (db: FakeDb) =>
		db.calls.filter((c) => c.path.endsWith("/undo"));

	it("a workspace admin can undo the move", async () => {
		const { user, db } = await open({ events: [githubMove()] });
		await screen.findByText("GitHub movió la tarea a En curso por la PR #12");
		await user.click(screen.getByRole("button", { name: "Deshacer" }));
		expect(await screen.findByText("Deshecho")).toBeInTheDocument();
		expect(undoCalls(db)).toEqual([
			expect.objectContaining({ method: "POST", path: "/events/e000020/undo" }),
		]);
	});

	it("a member is not offered it", async () => {
		await open({
			events: [githubMove()],
			session: "u2",
			members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
		});
		await screen.findByText("GitHub movió la tarea a En curso por la PR #12");
		expect(screen.queryByRole("button", { name: "Deshacer" })).toBeNull();
	});

	it("nor are the link lines, even for an admin", async () => {
		await open({
			taskLinks: links(),
			events: [
				makeEvent({
					id: "e000021",
					actorId: null,
					via: "system",
					clientName: "GitHub",
					kind: "link_added",
					data: {
						linkId: "l1",
						kind: "pr",
						repo: "acme/web",
						number: 12,
						sha: null,
						title: "Fix the sign-in",
						state: "open",
					},
				}),
			],
		});
		await screen.findByText(/^GitHub enlazó la PR/);
		expect(screen.queryByRole("button", { name: "Deshacer" })).toBeNull();
	});
});

describe("accessibility and language", () => {
	it("has no accessibility violations, in light and in dark", async () => {
		await open({ taskLinks: links(), events: [githubMove()] });
		await section();
		await screen.findByText("GitHub movió la tarea a En curso por la PR #12");
		await expectNoA11yViolations();
		document.documentElement.dataset.theme = "dark";
		try {
			await expectNoA11yViolations();
		} finally {
			delete document.documentElement.dataset.theme;
		}
	});

	it("speaks English", async () => {
		await open(
			{
				taskLinks: links(),
				events: [githubMove()],
				users: [{ ...ana, locale: "en" }, beto],
			},
			"en",
		);
		const heading = await screen.findByRole("heading", {
			level: 2,
			name: "Development",
		});
		const box = within(heading.closest("section") as HTMLElement);
		expect(box.getByText("Merged")).toBeInTheDocument();
		expect(box.getByText("On the default branch")).toBeInTheDocument();
		expect(
			await screen.findByText(
				"GitHub moved the task to En curso because of PR #12",
			),
		).toBeInTheDocument();
	});
});
