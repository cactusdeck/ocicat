import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { patchTaskDescription, uploadTaskAttachment } from "../../api/tasks";
import { activateLocale, t } from "../../i18n";
import { makeTask } from "../../testing/fixtures";
import { installFakeApi } from "../../testing/server";
import type { ToastInput } from "../../ui";
import {
	descriptionForCreate,
	filesToUpload,
	type QueuedFile,
	uploadQueued,
	useDraftAttachments,
} from "./draftAttachments";

const png = (name: string) => new File(["png"], name, { type: "image/png" });
const queued = (name: string, url: string | null = null): QueuedFile => ({
	id: name,
	file: png(name),
	name,
	url,
});

function setup(failures: Record<string, unknown> = {}) {
	const db = installFakeApi({
		tasks: [makeTask({ number: 1, title: "New one" })],
		failures: failures as never,
	});
	const qc = new QueryClient();
	const shown: ToastInput[] = [];
	const toast = { show: vi.fn((input: ToastInput) => shown.push(input)) };
	const args = {
		taskId: "t1",
		upload: (taskId: string, file: File, name: string) =>
			uploadTaskAttachment(qc, taskId, file, name),
		patchDescription: (taskId: string, md: string) =>
			patchTaskDescription(qc, taskId, md),
		toast,
		t,
	};
	const uploads = () =>
		db.calls.filter((c) => c.path === "/tasks/t1/attachments");
	const patches = () =>
		db.calls.filter((c) => c.method === "PATCH" && c.path === "/tasks/t1");
	return { db, args, shown, uploads, patches };
}

beforeAll(() => activateLocale("es"));

describe("files queued while a task is created", () => {
	it("uploads the files in order after the task exists", async () => {
		const { args, uploads, patches } = setup();
		await uploadQueued({
			...args,
			description: "",
			files: [queued("a.png"), queued("b.png"), queued("c.png")],
		});
		expect(uploads().map((c) => (c.body as { name: string }).name)).toEqual([
			"a.png",
			"b.png",
			"c.png",
		]);
		// Nothing pasted: the description is left alone.
		expect(patches()).toEqual([]);
	});

	it("rewrites the pasted images' links and patches the description once", async () => {
		const { db, args, patches } = setup();
		const files = [
			queued("shot.png", "blob:http://localhost/1"),
			queued("doc.png"),
			queued("other.png", "blob:http://localhost/2"),
		];
		const md =
			"Look ![shot.png](blob:http://localhost/1)\n\n![other.png](blob:http://localhost/2)";
		const sent = descriptionForCreate(md, files);
		expect(sent).toBe("Look ![shot.png](pending:0)\n\n![other.png](pending:2)");
		await uploadQueued({ ...args, description: sent, files });
		expect(patches()).toHaveLength(1);
		const [shot, , other] = db.attachments;
		expect(patches()[0]?.body).toEqual({
			description: `Look ![shot.png](${shot?.url})\n\n![other.png](${other?.url})`,
		});
		expect(db.attachments.map((a) => a.name)).toEqual([
			"shot.png",
			"doc.png",
			"other.png",
		]);
	});

	it("a failed upload leaves the task, names the file in a toast, and Reintentar uploads it and fixes the link", async () => {
		const { db, args, shown, patches } = setup({
			"POST /tasks/t1/attachments": {
				status: 500,
				code: "internal",
				message: "Boom",
			},
		});
		const files = [queued("shot.png", "blob:http://localhost/1")];
		const description = descriptionForCreate(
			"![shot.png](blob:http://localhost/1)",
			files,
		);
		await uploadQueued({ ...args, description, files });
		expect(db.tasks.map((x) => x.id)).toEqual(["t1"]);
		expect(patches()).toEqual([]);
		expect(shown).toHaveLength(1);
		expect(shown[0]).toMatchObject({
			title: "No se pudo subir shot.png",
			description: "Boom",
			tone: "error",
			action: { label: "Reintentar" },
		});
		// The server is back.
		delete db.failures["POST /tasks/t1/attachments"];
		await act(async () => shown[0]?.action?.onSelect());
		await waitFor(() => expect(patches()).toHaveLength(1));
		expect(patches()[0]?.body).toEqual({
			description: `![shot.png](${db.attachments[0]?.url})`,
		});
		expect(shown).toHaveLength(1);
	});

	it("a retry that fails again offers another retry", async () => {
		const { args, shown } = setup({
			"POST /tasks/t1/attachments": {
				status: 500,
				code: "internal",
				message: "Boom",
			},
		});
		await uploadQueued({ ...args, description: "", files: [queued("a.png")] });
		await act(async () => shown[0]?.action?.onSelect());
		await waitFor(() => expect(shown).toHaveLength(2));
		expect(shown[1]?.title).toBe("No se pudo subir a.png");
	});

	it("keeps uploading after the sheet has closed", async () => {
		const { db, args, uploads } = setup();
		db.latency = 50;
		const files = [queued("a.png"), queued("b.png")];
		let done: Promise<void> | undefined;
		const sheet = renderHook(() =>
			useEffect(() => {
				done = uploadQueued({ ...args, description: "", files });
			}, []),
		);
		sheet.unmount();
		await done;
		expect(uploads()).toHaveLength(2);
		expect(db.attachments).toHaveLength(2);
	});

	it("no blob: address reaches the server", async () => {
		const { args, db } = setup();
		const draft = renderHook(() => useDraftAttachments());
		let url = "";
		await act(async () => {
			url = (await draft.result.current.pasted(png("p.png"), "p.png")).url;
		});
		act(() => draft.result.current.add([png("f.png")]));
		expect(url.startsWith("blob:")).toBe(true);
		const md = `Before ![p.png](${url}) after`;
		const files = filesToUpload(md, draft.result.current.queued);
		const description = descriptionForCreate(md, files);
		await uploadQueued({ ...args, description, files });
		const bodies = JSON.stringify(db.calls.map((c) => c.body));
		expect(description).not.toContain("blob:");
		expect(bodies).not.toContain("blob:");
		expect(db.attachments.map((a) => a.name)).toEqual(["p.png", "f.png"]);
	});

	it("a pasted image deleted from the description is not uploaded", async () => {
		const files = [
			queued("kept.png", "blob:x/1"),
			queued("gone.png", "blob:x/2"),
			queued("file.png"),
		];
		expect(
			filesToUpload("![kept.png](blob:x/1)", files).map((q) => q.name),
		).toEqual(["kept.png", "file.png"]);
	});

	it("takeAll empties the queue; remove takes one file out", () => {
		const draft = renderHook(() => useDraftAttachments());
		act(() => draft.result.current.add([png("a.png"), png("b.png")]));
		const [first] = draft.result.current.queued;
		act(() => draft.result.current.remove(first?.id ?? ""));
		expect(draft.result.current.queued.map((q) => q.name)).toEqual(["b.png"]);
		let taken: QueuedFile[] = [];
		act(() => {
			taken = draft.result.current.takeAll();
		});
		expect(taken.map((q) => q.name)).toEqual(["b.png"]);
		expect(draft.result.current.queued).toEqual([]);
	});
});
