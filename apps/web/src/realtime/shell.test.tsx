import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../testing/fixtures";
import { renderApp } from "../testing/render";
import { installRealtime } from "../testing/server";

const ana = makeUser();
const seed = () => ({
	users: [ana],
	members: { w1: [makeMember(ana, "admin")] },
	statuses: makeStatuses("p1"),
	tasks: [makeTask({ number: 1, title: "Primera", assigneeIds: ["u1"] })],
});

describe("the shell keeps its screens up to date", () => {
	it("a task another person created shows up without reloading", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/my", { db: seed() });
		await screen.findByText("Mostrando 1 de 1");
		// The other person's change lands on the server, then the event says so.
		db.tasks.push(
			makeTask({
				number: 2,
				title: "Hecha por otra persona",
				assigneeIds: ["u1"],
			}),
		);
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event({
				type: "task",
				op: "created",
				workspaceId: "w1",
				projectId: "p1",
				taskId: "t2",
				ref: "PUL-2",
				actorId: "u9",
				at: 1,
			});
		});
		await screen.findByText("Mostrando 2 de 2");
		expect(
			await screen.findByText("Hecha por otra persona"),
		).toBeInTheDocument();
	});

	it("says nothing while the connection is live", async () => {
		installRealtime();
		await renderApp("/w/acme/my", { db: seed() });
		await screen.findByText("Mostrando 1 de 1");
		expect(screen.queryByText("Sin conexión en vivo")).toBeNull();
	});
});
