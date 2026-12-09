import { z } from "zod";
import { trimmed } from "./common";

/**
 * Integrations → GitHub: a workspace connects a repository by pasting, in
 * GitHub's webhook settings, the events address and the secret Ocicat shows
 * once. Pull requests and commits that name a task (`PUL-12`) are linked to
 * it and, if the integration says so, move it.
 */

/** Largest GitHub event body accepted. */
export const GITHUB_EVENT_MAX_BYTES = 1024 * 1024;
/** Most distinct task references one GitHub event links. */
export const GITHUB_REFS_MAX = 20;
/** How long a GitHub delivery id is remembered, so a redelivery has no second effect. */
export const GITHUB_DELIVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** GitHub integrations one workspace may have. */
export const GITHUB_INTEGRATIONS_PER_WORKSPACE = 20;

export const GithubIntegrationDTO = z.object({
	id: z.string(),
	kind: z.literal("github"),
	workspaceId: z.string(),
	/** A name for people, usually `owner/repo`. */
	label: z.string(),
	/** Where GitHub posts: `OCICAT_PUBLIC_URL/api/v1/integrations/github/<id>/events`. */
	eventsUrl: z.string(),
	/** An opened (not draft) pull request starts its tasks. */
	moveOnOpen: z.boolean(),
	/** A merged pull request finishes its tasks. */
	moveOnMerge: z.boolean(),
	/** When GitHub last reached Ocicat with a valid signature (ms); `null` before. */
	lastEventAt: z.number().nullable(),
	createdAt: z.number(),
});
export type GithubIntegrationDTO = z.infer<typeof GithubIntegrationDTO>;

export const CreatedGithubIntegrationDTO = z.object({
	integration: GithubIntegrationDTO,
	/** Shown here only (and on rotation). */
	secret: z.string(),
});
export type CreatedGithubIntegrationDTO = z.infer<
	typeof CreatedGithubIntegrationDTO
>;

const IntegrationLabel = trimmed(1, 100);

export const CreateGithubIntegrationInput = z.object({
	label: IntegrationLabel,
});
export type CreateGithubIntegrationInput = z.input<
	typeof CreateGithubIntegrationInput
>;

export const UpdateGithubIntegrationInput = z
	.object({
		label: IntegrationLabel.optional(),
		moveOnOpen: z.boolean().optional(),
		moveOnMerge: z.boolean().optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateGithubIntegrationInput = z.input<
	typeof UpdateGithubIntegrationInput
>;

export const TASK_LINK_STATES = ["open", "merged", "closed"] as const;
export const TaskLinkState = z.enum(TASK_LINK_STATES);
export type TaskLinkState = z.infer<typeof TaskLinkState>;

/**
 * A pull request or commit linked to a task. A commit's `sha` is the short
 * one (7); a commit is `merged` once it reached the default branch.
 */
export const TaskLinkDTO = z.object({
	id: z.string(),
	provider: z.literal("github"),
	kind: z.enum(["pr", "commit"]),
	/** `owner/repo`. */
	repo: z.string(),
	/** The pull request's number; `null` for a commit. */
	number: z.number().nullable(),
	/** The commit's short sha; `null` for a pull request. */
	sha: z.string().nullable(),
	title: z.string(),
	state: TaskLinkState,
	/** GitHub login (or name) of the author, as GitHub sent it. */
	author: z.string().nullable(),
	url: z.string(),
	updatedAt: z.number(),
});
export type TaskLinkDTO = z.infer<typeof TaskLinkDTO>;

/**
 * The parts of GitHub's event bodies Ocicat reads (the rest is ignored). Links
 * must be https: they end up as links in the task's page.
 */
const HttpsUrl = z
	.string()
	.max(2000)
	.refine((u) => u.startsWith("https://"), { message: "Expected https" });
const GithubRepository = z.object({
	full_name: z.string().min(1).max(200),
	default_branch: z.string().max(255).optional(),
});

export const GithubPullRequestEvent = z.object({
	action: z.string().max(100),
	pull_request: z.object({
		number: z.number().int().positive(),
		title: z.string(),
		body: z.string().nullable().optional(),
		html_url: HttpsUrl,
		state: z.string(),
		draft: z.boolean().optional(),
		merged: z.boolean().nullable().optional(),
		user: z.object({ login: z.string() }).nullable().optional(),
		head: z.object({ ref: z.string() }).optional(),
	}),
	repository: GithubRepository,
});
export type GithubPullRequestEvent = z.infer<typeof GithubPullRequestEvent>;

export const GithubPushEvent = z.object({
	ref: z.string().optional(),
	repository: GithubRepository,
	commits: z
		.array(
			z.object({
				id: z.string().regex(/^[0-9a-f]{40}$/),
				message: z.string(),
				url: HttpsUrl,
				author: z
					.object({
						name: z.string().optional(),
						username: z.string().optional(),
					})
					.nullable()
					.optional(),
			}),
		)
		.default([]),
});
export type GithubPushEvent = z.infer<typeof GithubPushEvent>;
