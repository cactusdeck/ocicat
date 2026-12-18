import type { AttachmentDTO } from "@ocicat/shared";
import { useEffect, useRef, useState } from "react";
import type { useT } from "../../i18n";
import type { useToast } from "../../ui";

/** A file waiting for its task to exist. */
export interface QueuedFile {
	id: string;
	file: File;
	name: string;
	/**
	 * Pasted or dropped into the description: the `blob:` address the editor shows it with (never
	 * sent). Null for a file dropped on the attachments.
	 */
	url: string | null;
}

let lastId = 0;
const nextId = () => `q${++lastId}`;

/**
 * The files of a task being created: the ones dropped on its attachments and the images pasted in
 * its description. Nothing is uploaded yet (the task does not exist); a pasted image gets a local
 * address for the editor, given back when the sheet goes away.
 */
export function useDraftAttachments() {
	const [queued, setQueued] = useState<QueuedFile[]>([]);
	const latest = useRef(queued);
	latest.current = queued;
	const urls = useRef(new Set<string>());

	useEffect(
		() => () => {
			for (const url of urls.current) URL.revokeObjectURL(url);
			urls.current.clear();
		},
		[],
	);

	function push(entries: QueuedFile[]) {
		latest.current = [...latest.current, ...entries];
		setQueued(latest.current);
	}

	return {
		queued,
		add(files: File[]) {
			push(
				files.map((file) => ({
					id: nextId(),
					file,
					name: file.name,
					url: null,
				})),
			);
		},
		remove(id: string) {
			latest.current = latest.current.filter((q) => q.id !== id);
			setQueued(latest.current);
		},
		/** For the description editor: the file is kept for later, the editor shows it from here. */
		async pasted(file: File, name: string): Promise<{ url: string }> {
			const url = URL.createObjectURL(file);
			urls.current.add(url);
			push([{ id: nextId(), file, name, url }]);
			return { url };
		},
		/** The queue as it is now, emptied for the next task. */
		takeAll(): QueuedFile[] {
			const all = latest.current;
			latest.current = [];
			setQueued([]);
			return all;
		},
	};
}

export type DraftAttachments = ReturnType<typeof useDraftAttachments>;

const pendingUrl = (index: number) => `pending:${index}`;
const linkTo = (url: string) => `](${url})`;

/**
 * The description as it is sent with the new task: each queued pasted file's `blob:` address (only
 * this browser can read it) becomes `pending:<n>`, `n` being its place in `queued`, until it is
 * uploaded and the link is fixed.
 */
export function descriptionForCreate(md: string, queued: QueuedFile[]): string {
	let text = md;
	queued.forEach((q, index) => {
		if (q.url !== null)
			text = text.replaceAll(linkTo(q.url), linkTo(pendingUrl(index)));
	});
	return text;
}

/** The queued files a description still needs: a pasted image the person deleted again is dropped. */
export function filesToUpload(md: string, queued: QueuedFile[]): QueuedFile[] {
	return queued.filter((q) => q.url === null || md.includes(linkTo(q.url)));
}

type Toasts = Pick<ReturnType<typeof useToast>, "show">;

/**
 * Uploads the files of a task that was just created, in order, after it exists. Pasted images get
 * their link in the description fixed (one change of the description for the whole batch). A file
 * that fails is named in a toast with «Reintentar»; the task stays. Not tied to any screen: it goes
 * on after the sheet has closed.
 */
export async function uploadQueued({
	taskId,
	description,
	files,
	upload,
	patchDescription,
	toast,
	t,
}: {
	taskId: string;
	/** The description the task was created with (`descriptionForCreate`). */
	description: string;
	files: QueuedFile[];
	upload(taskId: string, file: File, name: string): Promise<AttachmentDTO>;
	patchDescription(taskId: string, md: string): Promise<unknown>;
	toast: Toasts;
	t: ReturnType<typeof useT>;
}): Promise<void> {
	// What the task's description says now, as this batch knows it.
	const state = { description };

	/** Puts the attachment's address where the pasted file was; true when the text changed. */
	function link(index: number, q: QueuedFile, attachment: AttachmentDTO) {
		if (q.url === null) return false;
		const next = state.description.replaceAll(
			linkTo(pendingUrl(index)),
			linkTo(attachment.url),
		);
		if (next === state.description) return false;
		state.description = next;
		return true;
	}

	async function saveDescription() {
		try {
			await patchDescription(taskId, state.description);
		} catch (error) {
			toast.show({
				title: error instanceof Error ? error.message : t("errors.generic"),
				tone: "error",
			});
		}
	}

	function failed(index: number, q: QueuedFile, error: unknown) {
		toast.show({
			title: t("tasks.upload.failed", { name: q.name }),
			// The server's reason, when it gave one (too big, the limit of files per task...).
			...(error instanceof Error && error.message
				? { description: error.message }
				: {}),
			tone: "error",
			action: {
				label: t("common.retry"),
				onSelect: () => void retry(index, q),
			},
		});
	}

	async function retry(index: number, q: QueuedFile) {
		try {
			const attachment = await upload(taskId, q.file, q.name);
			if (link(index, q, attachment)) await saveDescription();
		} catch (error) {
			failed(index, q, error);
		}
	}

	let changed = false;
	for (const [index, q] of files.entries()) {
		try {
			const attachment = await upload(taskId, q.file, q.name);
			if (link(index, q, attachment)) changed = true;
		} catch (error) {
			failed(index, q, error);
		}
	}
	if (changed) await saveDescription();
}
