import type { Db } from "./db/types";

export type Action =
	| "instance.manage"
	| "workspace.create"
	| "workspace.read"
	| "workspace.manage"
	| "member.read"
	| "member.invite"
	| "member.manage"
	| "team.read"
	| "team.manage"
	| "project.create"
	| "project.read"
	| "project.comment"
	| "project.write"
	| "project.manage"
	| "label.manage";

export type Resource =
	| { type: "instance" }
	| { type: "workspace"; workspaceId: string }
	| { type: "project"; workspaceId: string; projectId: string };

export type Actor =
	| {
			kind: "user";
			userId: string;
			via: "web" | "api" | "mcp";
			sessionId?: string;
	  }
	| { kind: "system" };

/** Authorization middleware: call `next()` to defer to the following policy. */
export type Policy = (
	q: { ctx: Ctx; actor: Actor; action: Action; resource: Resource },
	next: () => Promise<boolean>,
) => Promise<boolean>;

export interface PasswordHasher {
	hash(pw: string): Promise<string>;
	verify(pw: string, stored: string): Promise<boolean>;
}

export interface Mailer {
	send(msg: {
		to: string;
		subject: string;
		text: string;
		html: string;
	}): Promise<void>;
}

/** Everything a service needs from its environment; core never reaches for globals. */
export interface Ctx {
	db: Db;
	/** Current time in milliseconds since epoch. */
	now(): number;
	newId(): string;
	/** Opaque secret token (session, reset, invitation), URL-safe. */
	randomToken(): string;
	/** Lowercase hex digest. */
	sha256(s: string): Promise<string>;
	hasher: PasswordHasher;
	/** `null` when the instance has no mail configured. */
	mailer: Mailer | null;
	policies: Policy[];
	publicUrl: string;
	version: string;
	providers: { google: boolean; github: boolean };
}
