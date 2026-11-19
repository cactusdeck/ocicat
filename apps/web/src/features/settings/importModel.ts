import {
	IMPORT_MAX_BYTES,
	type ImportPreview,
	type ImportSource,
	type MemberDTO,
	type StartImportInput,
	type StatusCategory,
} from "@cactusdeck/pulso-shared";
import type { MessageKey } from "../../i18n";

/** The file each tool exports: what the chooser accepts and checks before sending. */
export const IMPORT_FILE: Record<
	ImportSource,
	{ ext: "csv" | "json"; accept: string }
> = {
	jira: { ext: "csv", accept: ".csv,text/csv" },
	linear: { ext: "csv", accept: ".csv,text/csv" },
	trello: { ext: "json", accept: ".json,application/json" },
};

/** Why a chosen file is refused before it leaves the browser (the server checks again). */
export function fileProblem(
	source: ImportSource,
	file: File,
): "wrongType" | "tooBig" | "empty" | null {
	if (!file.name.toLowerCase().endsWith(`.${IMPORT_FILE[source].ext}`))
		return "wrongType";
	if (file.size > IMPORT_MAX_BYTES) return "tooBig";
	if (file.size === 0) return "empty";
	return null;
}

/** What the admin is choosing in the review, started from the server's proposal. */
export interface ImportDraft {
	projects: {
		externalId: string;
		/** As the file names it: the labels say which project a field belongs to. */
		sourceName: string;
		taskCount: number;
		include: boolean;
		name: string;
		key: string;
	}[];
	/** Category by `statusKey(project, status)`. */
	categories: Record<string, StatusCategory>;
	/** Member id (or null, "Sin asignar") by the person's external id. */
	people: Record<string, string | null>;
}

export const statusKey = (projectExternalId: string, externalId: string) =>
	`${projectExternalId}\u0000${externalId}`;

export function draftFrom(preview: ImportPreview): ImportDraft {
	return {
		projects: preview.projects.map((p) => ({
			externalId: p.externalId,
			sourceName: p.name,
			taskCount: p.taskCount,
			include: true,
			name: p.name,
			key: p.key,
		})),
		categories: Object.fromEntries(
			preview.statuses.map((s) => [
				statusKey(s.projectExternalId, s.externalId),
				s.category,
			]),
		),
		people: Object.fromEntries(
			preview.people.map((p) => [p.externalId, p.memberId]),
		),
	};
}

/** The server's `ProjectKey`: 2 to 10 letters or digits, starting with a letter. */
const KEY = /^[A-Z][A-Z0-9]{1,9}$/;

/** The server's `freeKey`: `PUL` → `PUL2`, `PUL2` → `PUL3`… within 10 characters. */
export function freeKey(preferred: string, taken: ReadonlySet<string>): string {
	if (!taken.has(preferred)) return preferred;
	const base = preferred.replace(/[0-9]+$/, "") || preferred;
	for (let n = 2; ; n++) {
		const suffix = String(n);
		const candidate = base.slice(0, 10 - suffix.length) + suffix;
		if (!taken.has(candidate)) return candidate;
	}
}

export interface KeyProblem {
	message: MessageKey;
	/** A free key to offer instead. */
	suggestion?: string;
}

/**
 * What is wrong with each included project's key, as it is typed: its form, another project of
 * the import with the same key, or a key of the workspace (`taken`: the keys this page knows; the
 * server also knows retired ones and answers with its own suggestion).
 */
export function keyProblems(
	draft: ImportDraft,
	taken: ReadonlySet<string>,
): Map<string, KeyProblem> {
	const problems = new Map<string, KeyProblem>();
	const chosen = draft.projects.filter((p) => p.include);
	const all = new Set([...taken, ...chosen.map((p) => p.key)]);
	for (const p of chosen) {
		if (!KEY.test(p.key))
			problems.set(p.externalId, { message: "projects.dialog.keyInvalid" });
		else if (chosen.some((o) => o !== p && o.key === p.key))
			problems.set(p.externalId, { message: "import.review.key.repeated" });
		else if (taken.has(p.key))
			problems.set(p.externalId, {
				message: "import.review.key.taken",
				suggestion: freeKey(p.key, all),
			});
	}
	return problems;
}

/** The server's `ProjectName` is 1 to 60 characters once trimmed (the field stops at 60). */
export const PROJECT_NAME_MAX = 60;

/** Who can take tasks: enabled, and not a guest unless an installation admin (the server's rule). */
export const canTakeTasks = (m: MemberDTO) =>
	!m.user.disabled && (m.role !== "guest" || m.user.isInstanceAdmin);

/**
 * The reviewed choices as the server takes them: the included projects, every status of those
 * projects with its category, and every person with their member (one who can no longer take
 * tasks is sent as unassigned).
 */
export function startInput(
	draft: ImportDraft,
	preview: ImportPreview,
	assignable: ReadonlySet<string>,
): StartImportInput {
	const included = new Set(
		draft.projects.filter((p) => p.include).map((p) => p.externalId),
	);
	return {
		projects: draft.projects
			.filter((p) => p.include)
			.map((p) => ({
				externalId: p.externalId,
				key: p.key,
				name: p.name.trim(),
			})),
		statuses: preview.statuses
			.filter((s) => included.has(s.projectExternalId))
			.map((s) => ({
				projectExternalId: s.projectExternalId,
				externalId: s.externalId,
				category:
					draft.categories[statusKey(s.projectExternalId, s.externalId)] ??
					s.category,
			})),
		people: preview.people.map((p) => {
			const memberId = draft.people[p.externalId] ?? null;
			return {
				externalId: p.externalId,
				memberId:
					memberId !== null && assignable.has(memberId) ? memberId : null,
			};
		}),
	};
}
