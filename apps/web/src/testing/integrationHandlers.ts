import {
	CreateGithubIntegrationInput,
	GITHUB_INTEGRATIONS_PER_WORKSPACE,
	type GithubIntegrationDTO,
	type TaskLinkDTO,
	UpdateGithubIntegrationInput,
	type WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";

/** `PULSO_PUBLIC_URL` of the fake installation: the events address starts with it. */
export const FAKE_PUBLIC_URL = "https://pulso.example.com";

const eventsUrlOf = (id: string) =>
	`${FAKE_PUBLIC_URL}/api/v1/integrations/github/${id}/events`;

/** A GitHub integration as the fake server keeps it (the DTO already names its workspace). */
export type FakeGithubIntegration = GithubIntegrationDTO;

/** A pull request or commit linked to a task, as the fake server keeps it. */
export interface FakeTaskLink extends TaskLinkDTO {
	taskId: string;
	createdAt: number;
}

export const makeFakeGithubIntegration = (
	over: Partial<FakeGithubIntegration> = {},
): FakeGithubIntegration => {
	const id = over.id ?? "gh1";
	return {
		id,
		kind: "github",
		workspaceId: "w1",
		label: "acme/web",
		eventsUrl: eventsUrlOf(id),
		moveOnOpen: true,
		moveOnMerge: true,
		lastEventAt: null,
		createdAt: 1_700_000_000_000,
		...over,
	};
};

export const makeFakeTaskLink = (
	over: Partial<FakeTaskLink> = {},
): FakeTaskLink => ({
	id: "l1",
	taskId: "t1",
	provider: "github",
	kind: "pr",
	repo: "acme/web",
	number: 12,
	sha: null,
	title: "Arreglar el inicio de sesión",
	state: "open",
	author: "octocat",
	url: "https://github.com/acme/web/pull/12",
	updatedAt: 1_700_000_000_000,
	createdAt: 1_700_000_000_000,
	...over,
});

/** `loadTaskLinks`: a task's links, oldest first. */
export function linksOfTask(db: FakeDb, taskId: string): TaskLinkDTO[] {
	return db.taskLinks
		.filter((l) => l.taskId === taskId)
		.sort((a, b) =>
			a.createdAt !== b.createdAt
				? a.createdAt - b.createdAt
				: a.id < b.id
					? -1
					: 1,
		)
		.map(({ taskId: _t, createdAt: _c, ...link }) => link);
}

export interface IntegrationHandlerHelpers {
	err(
		status: number,
		code: string,
		message: string,
		details?: unknown,
	): Response;
	rec(
		method: string,
		request: Request,
	): Promise<Record<string, unknown> | undefined>;
	failure(method: string, path: string): Response | null;
	me(): { id: string } | null;
	unauth(): Response;
	forbidden(): Response;
	roleIn(wsId: string): string | undefined;
	ws(ref: string | readonly string[] | undefined): WorkspaceDTO | undefined;
}

/** `parseInput` on the server: the first issue names the field. */
const invalid = (
	h: IntegrationHandlerHelpers,
	issues: { path: PropertyKey[]; message: string }[],
) => {
	const field = issues[0]?.path.map(String).join(".") ?? "";
	return h.err(
		422,
		"validation",
		`Valor no válido${field ? ` en «${field}»` : ""}: ${issues[0]?.message ?? ""}`.trim(),
		{ field },
	);
};

const SECRET_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const fakeSecret = (seed: number) =>
	`whsec_${Array.from(
		{ length: 40 },
		(_, i) => SECRET_ALPHABET[(seed * 13 + i * 5) % 36],
	).join("")}`;

/**
 * The fake of the management routes in `apps/server/src/http/routes/github.ts` (and
 * `core/services/githubEvents.ts`): admins of the workspace with a session only (a member
 * or guest gets 403, an outsider 404); the secret comes back once, on connecting and on
 * rotating. GitHub's own events route is not faked: tests put links in `db.taskLinks`.
 */
export function integrationHandlers(db: FakeDb, h: IntegrationHandlerHelpers) {
	const { err } = h;
	const notFound = () =>
		err(404, "not_found", "No encontramos esa integración");
	/** `assertManages` on a workspace: 401, 404 for an outsider, 403 for a member or guest. */
	const managedWorkspace = (
		ref: string | readonly string[] | undefined,
	): { ws: WorkspaceDTO } | { reply: Response } => {
		if (!h.me()) return { reply: h.unauth() };
		const ws = h.ws(ref);
		const role = ws ? h.roleIn(ws.id) : undefined;
		if (!ws || !role)
			return {
				reply: err(404, "not_found", "No encontramos ese espacio de trabajo"),
			};
		if (role !== "admin") return { reply: h.forbidden() };
		return { ws };
	};
	/** `loadManaged`: an outsider learns nothing, as for an integration that does not exist. */
	const managed = (
		id: string | readonly string[] | undefined,
	): { integration: FakeGithubIntegration } | { reply: Response } => {
		if (!h.me()) return { reply: h.unauth() };
		const integration = db.githubIntegrations.find((x) => x.id === id);
		const role = integration ? h.roleIn(integration.workspaceId) : undefined;
		if (!integration || !role) return { reply: notFound() };
		if (role !== "admin") return { reply: h.forbidden() };
		return { integration };
	};

	return [
		http.get(`${BASE}/workspaces/:ws/integrations/github`, ({ params }) => {
			const g = managedWorkspace(params.ws);
			if ("reply" in g) return g.reply;
			db.reads.push(`/workspaces/${g.ws.id}/integrations/github`);
			return HttpResponse.json(
				db.githubIntegrations
					.filter((x) => x.workspaceId === g.ws.id)
					.sort((a, b) =>
						a.createdAt !== b.createdAt
							? a.createdAt - b.createdAt
							: a.id < b.id
								? -1
								: 1,
					),
			);
		}),

		http.post(
			`${BASE}/workspaces/:ws/integrations/github`,
			async ({ request, params }) => {
				const body = await h.rec("POST", request);
				const g = managedWorkspace(params.ws);
				if ("reply" in g) return g.reply;
				const bad = h.failure(
					"POST",
					`/workspaces/${g.ws.id}/integrations/github`,
				);
				if (bad) return bad;
				const parsed = CreateGithubIntegrationInput.safeParse(body);
				if (!parsed.success) return invalid(h, parsed.error.issues);
				if (
					db.githubIntegrations.filter((x) => x.workspaceId === g.ws.id)
						.length >= GITHUB_INTEGRATIONS_PER_WORKSPACE
				)
					return err(
						422,
						"validation",
						`Un espacio puede conectar como máximo ${GITHUB_INTEGRATIONS_PER_WORKSPACE} repositorios`,
						{ field: "label", max: GITHUB_INTEGRATIONS_PER_WORKSPACE },
					);
				const n = db.nextId++;
				const integration = makeFakeGithubIntegration({
					id: `gh${n}`,
					workspaceId: g.ws.id,
					label: parsed.data.label,
					createdAt: Date.now(),
				});
				db.githubIntegrations.push(integration);
				return HttpResponse.json(
					{ integration, secret: fakeSecret(n) },
					{ status: 201 },
				);
			},
		),

		http.patch(`${BASE}/integrations/:id`, async ({ request, params }) => {
			const body = await h.rec("PATCH", request);
			const g = managed(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("PATCH", `/integrations/${g.integration.id}`);
			if (bad) return bad;
			const parsed = UpdateGithubIntegrationInput.safeParse(body);
			if (!parsed.success) return invalid(h, parsed.error.issues);
			const { label, moveOnOpen, moveOnMerge } = parsed.data;
			const integration = g.integration;
			if (label !== undefined) integration.label = label;
			if (moveOnOpen !== undefined) integration.moveOnOpen = moveOnOpen;
			if (moveOnMerge !== undefined) integration.moveOnMerge = moveOnMerge;
			return HttpResponse.json(integration);
		}),

		http.delete(`${BASE}/integrations/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			const g = managed(params.id);
			if ("reply" in g) return g.reply;
			const bad = h.failure("DELETE", `/integrations/${g.integration.id}`);
			if (bad) return bad;
			// The links it made stay with their tasks.
			db.githubIntegrations = db.githubIntegrations.filter(
				(x) => x.id !== g.integration.id,
			);
			return new HttpResponse(null, { status: 204 });
		}),

		http.post(
			`${BASE}/integrations/:id/rotate-secret`,
			async ({ request, params }) => {
				await h.rec("POST", request);
				const g = managed(params.id);
				if ("reply" in g) return g.reply;
				const bad = h.failure(
					"POST",
					`/integrations/${g.integration.id}/rotate-secret`,
				);
				if (bad) return bad;
				return HttpResponse.json({
					integration: g.integration,
					secret: fakeSecret(db.nextId++),
				});
			},
		),
	];
}
