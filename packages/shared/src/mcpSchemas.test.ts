import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	AddCommentInput,
	AgentDTO,
	AgentSessionDTO,
	AuthorizeQuery,
	BulkUpdateInput,
	ClaimIssueInput,
	ClientRegistrationInput,
	CreateAgentInput,
	CreatedTokenDTO,
	CreateIssueInput,
	CreateTokenInput,
	DeleteIssueInput,
	GetContextInput,
	GetIssueInput,
	isValidRedirectUri,
	isValidWebhookUrl,
	LinkIssuesInput,
	ListProjectsInput,
	MCP_TOOL_INPUTS,
	MyQueueInput,
	OAuthErrorBody,
	PersonRef,
	ProjectDetailDTO,
	ReleaseIssueInput,
	SearchIssuesInput,
	SetAgentWebhookInput,
	TaskEventDTO,
	TaskSummaryDTO,
	TokenDTO,
	TokenRequest,
	UndoInput,
	UpdateIssueInput,
	UpdateProjectInput,
	UpdateWorkspaceInput,
	WorkspaceDTO,
} from "./index";

const tokenDto = {
	id: "t1",
	workspaceId: "w1",
	name: "laptop",
	prefix: "aB3dE5gH",
	scope: "write",
	projectIds: null,
	createdAt: 1,
	lastUsedAt: null,
	expiresAt: null,
	revokedAt: null,
	clientName: null,
	kind: "pat",
};

describe("token schemas", () => {
	it("CreateTokenInput trims the name and takes closed expiries", () => {
		const ok = CreateTokenInput.parse({
			workspaceId: "w1",
			name: "  laptop ",
			scope: "read",
			projectIds: ["p1"],
			expiresInDays: 30,
		});
		expect(ok.name).toBe("laptop");
		const bad = {
			workspaceId: "w1",
			name: "x",
			scope: "read",
			projectIds: null,
		};
		expect(
			CreateTokenInput.safeParse({ ...bad, expiresInDays: 10 }).success,
		).toBe(false);
		expect(
			CreateTokenInput.safeParse({ ...bad, expiresInDays: null }).success,
		).toBe(true);
		expect(
			CreateTokenInput.safeParse({ ...bad, name: " ", expiresInDays: 7 })
				.success,
		).toBe(false);
		expect(
			CreateTokenInput.safeParse({ ...bad, scope: "admin", expiresInDays: 7 })
				.success,
		).toBe(false);
		expect(
			CreateTokenInput.safeParse({
				...bad,
				projectIds: Array.from({ length: 51 }, (_, i) => `p${i}`),
				expiresInDays: 7,
			}).success,
		).toBe(false);
	});

	it("TokenDTO carries the workspace; CreatedTokenDTO adds the secret", () => {
		expect(TokenDTO.parse(tokenDto).workspaceId).toBe("w1");
		expect(
			CreatedTokenDTO.parse({ ...tokenDto, token: "ocicat_pat_x" }).token,
		).toBe("ocicat_pat_x");
		expect(CreatedTokenDTO.safeParse(tokenDto).success).toBe(false);
	});
});

describe("OAuth schemas", () => {
	const reg = (uris: string[]) =>
		ClientRegistrationInput.safeParse({
			client_name: "Cursor",
			redirect_uris: uris,
		});

	it("redirect URIs: https, or http on loopback with any port", () => {
		expect(reg(["https://app.example.com/cb"]).success).toBe(true);
		expect(reg(["http://127.0.0.1:3333/cb"]).success).toBe(true);
		expect(reg(["http://localhost:8080/cb"]).success).toBe(true);
		expect(reg(["http://[::1]:9/cb"]).success).toBe(true);
		expect(reg(["http://evil.com/cb"]).success).toBe(false);
		expect(reg(["http://localhost.evil.com/cb"]).success).toBe(false);
		expect(reg(["https://app.example.com/cb#frag"]).success).toBe(false);
		expect(reg(["https://*.example.com/cb"]).success).toBe(false);
		expect(reg(["https://app.example.com/*"]).success).toBe(false);
		expect(reg(["https://user:pw@app.example.com/cb"]).success).toBe(false);
		expect(reg(["javascript:alert(1)"]).success).toBe(false);
		expect(reg(["not a url"]).success).toBe(false);
		expect(reg([]).success).toBe(false);
		expect(
			reg(Array.from({ length: 6 }, (_, i) => `https://a.com/${i}`)).success,
		).toBe(false);
		expect(isValidRedirectUri("https://a.com/cb")).toBe(true);
	});

	it("redirect URIs reject control characters anywhere", () => {
		expect(isValidRedirectUri("https://a.com/cb\u0000x")).toBe(false);
		expect(isValidRedirectUri("https://a.com/cb?x=\u007f")).toBe(false);
		expect(isValidRedirectUri("https://a.com/cb\ty")).toBe(false);
		expect(isValidRedirectUri("https://a.com/cb\u001fy")).toBe(false);
	});

	it("registration keeps RFC 7591 snake_case and only public clients", () => {
		const ok = ClientRegistrationInput.parse({
			client_name: "Cursor",
			redirect_uris: ["https://a.com/cb"],
			grant_types: ["authorization_code", "refresh_token"],
			token_endpoint_auth_method: "none",
		});
		expect(ok.token_endpoint_auth_method).toBe("none");
		expect(
			ClientRegistrationInput.safeParse({
				client_name: "x",
				redirect_uris: ["https://a.com/cb"],
				token_endpoint_auth_method: "client_secret_basic",
			}).success,
		).toBe(false);
	});

	const authz = {
		response_type: "code",
		client_id: "c1",
		redirect_uri: "https://a.com/cb",
		code_challenge: "a".repeat(43),
		code_challenge_method: "S256",
	};
	it("AuthorizeQuery requires S256 PKCE", () => {
		expect(AuthorizeQuery.safeParse(authz).success).toBe(true);
		expect(
			AuthorizeQuery.safeParse({ ...authz, code_challenge_method: "plain" })
				.success,
		).toBe(false);
		expect(
			AuthorizeQuery.safeParse({ ...authz, response_type: "token" }).success,
		).toBe(false);
		expect(
			AuthorizeQuery.safeParse({ ...authz, code_challenge: "short" }).success,
		).toBe(false);
		expect(
			AuthorizeQuery.safeParse({
				...authz,
				scope: "read",
				state: "s",
				resource: "https://p.example/mcp",
			}).success,
		).toBe(true);
	});

	it("AuthorizeQuery challenge and redirect_uri are checked strictly", () => {
		const base = {
			response_type: "code",
			client_id: "c1",
			redirect_uri: "https://a.com/cb",
			code_challenge: "a".repeat(43),
			code_challenge_method: "S256",
		};
		const ok = (o: object) =>
			AuthorizeQuery.safeParse({ ...base, ...o }).success;
		expect(ok({})).toBe(true);
		expect(ok({ code_challenge: "a".repeat(44) })).toBe(false);
		expect(ok({ code_challenge: `${"a".repeat(42)}.` })).toBe(false);
		expect(ok({ code_challenge: `${"a".repeat(42)}-` })).toBe(true);
		expect(ok({ redirect_uri: "http://evil.com/cb" })).toBe(false);
		expect(ok({ redirect_uri: "http://127.0.0.1:3333/cb" })).toBe(true);
		expect(
			OAuthErrorBody.safeParse({ error: "unsupported_response_type" }).success,
		).toBe(true);
	});

	it("TokenRequest is a union on grant_type", () => {
		const code = {
			grant_type: "authorization_code",
			code: "c",
			code_verifier: "v".repeat(43),
			redirect_uri: "https://a.com/cb",
			client_id: "c1",
		};
		expect(TokenRequest.safeParse(code).success).toBe(true);
		expect(
			TokenRequest.safeParse({ ...code, code_verifier: "short" }).success,
		).toBe(false);
		expect(
			TokenRequest.safeParse({
				grant_type: "refresh_token",
				refresh_token: "r",
				client_id: "c1",
			}).success,
		).toBe(true);
		expect(
			TokenRequest.safeParse({ grant_type: "password", client_id: "c1" })
				.success,
		).toBe(false);
		expect(
			TokenRequest.safeParse({ grant_type: "refresh_token", client_id: "c1" })
				.success,
		).toBe(false);
	});
});

describe("agent schemas", () => {
	it("CreateAgentInput", () => {
		const a = CreateAgentInput.parse({
			workspaceId: "w",
			name: " Robot ",
			avatarColor: "teal",
		});
		expect(a.name).toBe("Robot");
		expect(
			CreateAgentInput.safeParse({
				workspaceId: "w",
				name: "R",
				avatarColor: "#fff",
			}).success,
		).toBe(false);
	});
	it("AgentDTO and AgentSessionDTO", () => {
		expect(
			AgentDTO.safeParse({
				id: "a",
				name: "Robot",
				avatarUrl: null,
				avatarColor: "teal",
				createdAt: 1,
				disabled: false,
				webhook: {
					url: "https://h.example/x",
					lastStatus: null,
					lastAt: null,
					allowPrivate: false,
					paused: null,
				},
				tokens: 2,
			}).success,
		).toBe(true);
		expect(
			AgentSessionDTO.safeParse({
				id: "s",
				tokenId: "t",
				tokenName: "laptop",
				clientName: "Cursor",
				userId: "u",
				startedAt: 1,
				lastSeenAt: 2,
				changes: 3,
				pending: 2,
				undoneAt: null,
			}).success,
		).toBe(true);
	});
	it("webhook URLs have their own rule", () => {
		// Any host over http(s); the "local network" decision is the server's.
		expect(isValidWebhookUrl("http://n8n:5678/hook?a=*")).toBe(true);
		expect(isValidWebhookUrl("http://192.168.1.5/hook")).toBe(true);
		// final wave I4: a port is at most 65535
		expect(isValidWebhookUrl("https://hooks.example.com:65535/x")).toBe(true);
		expect(isValidWebhookUrl("https://hooks.example.com:65536/x")).toBe(false);
		expect(isValidWebhookUrl("https://hooks.example.com:99999/x")).toBe(false);
		expect(isValidWebhookUrl("https://u:p@h.example/x")).toBe(false);
		expect(isValidWebhookUrl("https://h.example/x#a")).toBe(false);
		expect(isValidWebhookUrl("https://h.example/x y")).toBe(false);
		expect(isValidWebhookUrl("https://h.example/x\u0000")).toBe(false);
		expect(isValidWebhookUrl("javascript:alert(1)")).toBe(false);
		expect(isValidWebhookUrl("https://")).toBe(false);
		expect(
			SetAgentWebhookInput.safeParse({ url: "http://n8n:5678/hook" }).success,
		).toBe(true);
	});

	it("SetAgentWebhookInput", () => {
		expect(SetAgentWebhookInput.safeParse({ url: null }).success).toBe(true);
		expect(
			SetAgentWebhookInput.safeParse({
				url: "https://h.example/x",
				rotateSecret: true,
			}).success,
		).toBe(true);
		expect(
			SetAgentWebhookInput.safeParse({ url: "ftp://h.example/x" }).success,
		).toBe(false);
		expect(
			SetAgentWebhookInput.safeParse({ url: "https://h.example/x#a" }).success,
		).toBe(false);
	});
});

describe("fields the plan forgot (C9)", () => {
	it("are optional on existing DTOs so older producers still type", () => {
		const ev = {
			id: "e",
			taskId: "t",
			actorId: null,
			via: "mcp",
			clientName: "Cursor",
			kind: "title",
			data: {},
			createdAt: 1,
		};
		expect(TaskEventDTO.parse(ev).tokenName).toBeUndefined();
		expect(
			TaskEventDTO.parse({ ...ev, tokenName: "laptop", agentSessionId: "s1" })
				.tokenName,
		).toBe("laptop");
		expect(
			WorkspaceDTO.parse({
				id: "w",
				slug: "ab",
				name: "A",
				createdAt: 1,
				mcpAllowDelete: true,
			}).mcpAllowDelete,
		).toBe(true);
		expect(
			UpdateWorkspaceInput.parse({ mcpAllowDelete: false }).mcpAllowDelete,
		).toBe(false);
		expect(
			UpdateProjectInput.parse({ agentInstructions: "Be brief" })
				.agentInstructions,
		).toBe("Be brief");
		expect(
			UpdateProjectInput.safeParse({ agentInstructions: "x".repeat(20_001) })
				.success,
		).toBe(false);
		expect(ProjectDetailDTO.shape.agentInstructions).toBeDefined();
		expect(TaskSummaryDTO.shape.claim).toBeDefined();
	});
});

describe("MCP tool inputs", () => {
	it("PersonRef accepts me, yo, names and emails", () => {
		for (const v of ["me", "yo", "Ada Lovelace", "ada@acme.com"])
			expect(PersonRef.safeParse(v).success).toBe(true);
		expect(PersonRef.safeParse("").success).toBe(false);
	});

	it("CreateIssueInput takes 1..20 tasks", () => {
		const one = { project: "PUL", title: "Fix login" };
		expect(CreateIssueInput.safeParse({ issues: [one] }).success).toBe(true);
		expect(CreateIssueInput.safeParse({ issues: [] }).success).toBe(false);
		expect(
			CreateIssueInput.safeParse({
				issues: Array.from({ length: 20 }, () => one),
			}).success,
		).toBe(true);
		expect(
			CreateIssueInput.safeParse({
				issues: Array.from({ length: 21 }, () => one),
			}).success,
		).toBe(false);
	});

	it("BulkUpdateInput takes up to 100 tasks", () => {
		const refs = (n: number) =>
			Array.from({ length: n }, (_, i) => `PUL-${i + 1}`);
		const changes = { status: "Done" };
		expect(
			BulkUpdateInput.safeParse({ issues: refs(100), changes }).success,
		).toBe(true);
		expect(
			BulkUpdateInput.safeParse({ issues: refs(101), changes }).success,
		).toBe(false);
		expect(BulkUpdateInput.safeParse({ issues: [], changes }).success).toBe(
			false,
		);
	});

	it("bounds the number of custom fields a call names", () => {
		const keys = (n: number) =>
			Object.fromEntries(Array.from({ length: n }, (_, i) => [`F${i}`, "x"]));
		expect(
			SearchIssuesInput.safeParse({ project: "PUL", fields: keys(10) }).success,
		).toBe(true);
		const tooMany = SearchIssuesInput.safeParse({
			project: "PUL",
			fields: keys(11),
		});
		expect(tooMany.success).toBe(false);
		expect(tooMany.error?.issues[0]?.message).toMatch(/at most 10 fields/i);
		expect(
			UpdateIssueInput.safeParse({ issue: "PUL-1", fields: keys(20) }).success,
		).toBe(true);
		const tooManyValues = UpdateIssueInput.safeParse({
			issue: "PUL-1",
			fields: keys(21),
		});
		expect(tooManyValues.success).toBe(false);
		expect(tooManyValues.error?.issues[0]?.message).toMatch(
			/at most 20 fields/i,
		);
		expect(
			CreateIssueInput.safeParse({
				issues: [{ project: "PUL", title: "x", fields: keys(21) }],
			}).success,
		).toBe(false);
	});

	it("the other tools parse a typical call", () => {
		expect(
			SearchIssuesInput.parse({ query: "login", assignee: "yo" }).limit,
		).toBe(20);
		expect(SearchIssuesInput.safeParse({ limit: 51 }).success).toBe(false);
		expect(GetIssueInput.safeParse({ issue: "PUL-12" }).success).toBe(true);
		expect(
			UpdateIssueInput.safeParse({
				issue: "PUL-12",
				status: "In review",
				addLabels: ["bug"],
			}).success,
		).toBe(true);
		expect(
			UpdateIssueInput.safeParse({ issue: "PUL-12", dueDate: "2026-13-45x" })
				.success,
		).toBe(false);
		expect(
			AddCommentInput.safeParse({ issue: "PUL-12", body: "Done" }).success,
		).toBe(true);
		expect(
			AddCommentInput.safeParse({ issue: "PUL-12", body: "" }).success,
		).toBe(false);
		expect(
			LinkIssuesInput.safeParse({
				issue: "PUL-1",
				target: "PUL-2",
				type: "blocks",
			}).success,
		).toBe(true);
		expect(
			LinkIssuesInput.safeParse({
				issue: "PUL-1",
				target: "PUL-2",
				type: "parent",
			}).success,
		).toBe(false);
		expect(ListProjectsInput.safeParse({}).success).toBe(true);
		expect(MyQueueInput.safeParse({}).success).toBe(true);
		expect(ClaimIssueInput.safeParse({ issue: "PUL-1" }).success).toBe(true);
		expect(ReleaseIssueInput.safeParse({ issue: "PUL-1" }).success).toBe(true);
		expect(DeleteIssueInput.safeParse({ issue: "PUL-1" }).success).toBe(true);
		expect(GetContextInput.safeParse({ project: "PUL" }).success).toBe(true);
	});

	it("UndoInput is one flat object; exactly-one is enforced in core", () => {
		expect(UndoInput.safeParse({ eventId: "e" }).success).toBe(true);
		expect(UndoInput.safeParse({ sessionId: "s" }).success).toBe(true);
		expect(UndoInput.safeParse({ eventId: "e", sessionId: "s" }).success).toBe(
			true,
		);
		expect(UndoInput.safeParse({ eventId: "e", other: 1 }).success).toBe(false);
	});

	it("every tool input is strict: a misnamed field fails instead of being dropped", () => {
		const r = UpdateIssueInput.safeParse({ issue: "PUL-1", assignees: ["me"] });
		expect(r.success).toBe(false);
		if (!r.success)
			expect(JSON.stringify(r.error.issues)).toContain("assignees");
		expect(
			CreateIssueInput.safeParse({
				issues: [{ project: "PUL", title: "t", assignee: "me" }],
			}).success,
		).toBe(false);
		expect(
			BulkUpdateInput.safeParse({
				issues: ["PUL-1"],
				changes: { status: "Done", title: "x" },
			}).success,
		).toBe(false);
		for (const [name, schema] of Object.entries(MCP_TOOL_INPUTS)) {
			const js = z.toJSONSchema(schema, { io: "input" }) as Record<
				string,
				unknown
			>;
			expect(js.additionalProperties, name).toBe(false);
		}
	});

	it("every tool input converts to JSON Schema with every field described", () => {
		const names = Object.keys(MCP_TOOL_INPUTS);
		expect(names).toEqual(
			expect.arrayContaining([
				"search_issues",
				"get_issue",
				"create_issue",
				"update_issue",
				"bulk_update",
				"add_comment",
				"link_issues",
				"list_projects",
				"my_queue",
				"claim_issue",
				"release_issue",
				"get_context",
				"undo",
				"delete_issue",
			]),
		);
		const missing: string[] = [];
		const walk = (path: string, node: unknown): void => {
			if (!node || typeof node !== "object") return;
			const n = node as Record<string, unknown>;
			const props = n.properties as
				| Record<string, Record<string, unknown>>
				| undefined;
			if (props)
				for (const [k, v] of Object.entries(props)) {
					if (typeof v.description !== "string" || v.description.length < 5)
						missing.push(`${path}.${k}`);
					walk(`${path}.${k}`, v);
				}
			if (n.items) walk(`${path}[]`, n.items);
			for (const key of ["anyOf", "oneOf"])
				if (Array.isArray(n[key]))
					for (const [i, v] of (n[key] as unknown[]).entries())
						walk(`${path}|${i}`, v);
		};
		for (const [name, schema] of Object.entries(MCP_TOOL_INPUTS)) {
			const js = z.toJSONSchema(schema, { io: "input" });
			expect(js.type, name).toBe("object");
			walk(name, js);
		}
		expect(missing).toEqual([]);
	});

	it("descriptions carry a human reference example", () => {
		const js = JSON.stringify(z.toJSONSchema(GetIssueInput, { io: "input" }));
		expect(js).toContain("OCI-12");
	});
});

describe("MCP tool descriptions", () => {
	it("give their examples in English", () => {
		const listed = Object.values(MCP_TOOL_INPUTS).map((input) =>
			JSON.stringify(z.toJSONSchema(input, { io: "input" })),
		);
		expect(listed.join("")).not.toContain("Lanzamiento");
		expect(listed.join("")).toContain('\\"Launch\\"');
	});
});
