import type { LiveEventItem, SmtpSecurity } from "@cactusdeck/pulso-shared";
import type { Dialect } from "./db/dialect";
import type { Db, DbOrTx } from "./db/types";
import type { ExtensionHooks } from "./extensions";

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
	/**
	 * Publishing a read-only public link to the project's board. Not one of
	 * the project actions a member holds: Community gives it to the
	 * workspace's admins (and the installation's), never to a token; a policy
	 * may widen it.
	 */
	| "project.share"
	| "label.manage"
	/** Milestones are for members and admins; guests do not see them. */
	| "milestone.read"
	| "milestone.manage"
	/**
	 * An extension's own actions (`ext.<id>.<name>`). Community never grants
	 * one: only a policy in `ctx.policies` can, and a token only when the
	 * extension declares it in `ctx.hooks.tokenActions`.
	 */
	| `ext.${string}`;

export type Resource =
	| { type: "instance" }
	| { type: "workspace"; workspaceId: string }
	| { type: "project"; workspaceId: string; projectId: string };

/**
 * What a personal or OAuth token is allowed to do, carried by the actor that
 * authenticated with it. It only narrows the person's own rights (see the
 * scope wrapper in `policy.ts`), never widens them.
 */
export interface ActorToken {
	id: string;
	/** A token belongs to ONE workspace; anything of another one does not exist for it. */
	workspaceId: string;
	scope: "read" | "write";
	/** `null` = every project the person can read in the workspace. */
	projectIds: string[] | null;
	/** The OAuth client's name (or what an MCP client reported); `null` for personal tokens. */
	clientName: string | null;
	/** The token's own name, kept in the history after the token is gone. */
	name?: string;
}

export type Actor =
	| {
			kind: "user";
			userId: string;
			via: "web" | "api" | "mcp";
			/** Cookie session; absent for token actors. */
			sessionId?: string;
			/** Present only when the action comes with a token. */
			token?: ActorToken;
			/** Groups what one agent session did (MCP), for the history and undo. */
			agentSessionId?: string;
	  }
	/**
	 * Pulso itself. `clientName` names an outside source acting through it
	 * ("GitHub", an import); the history shows it instead of "Pulso".
	 */
	| {
			kind: "system";
			clientName?: string;
			/**
			 * Groups what one run of Pulso or of an extension did (stored as the history's session):
			 * a workspace admin with a browser session may undo one of its changes or the whole run.
			 * Shape `SYSTEM_RUN_ID` (`<extension id>:<rest>`); another shape fails the write.
			 */
			runId?: string;
	  };

/**
 * Authorization middleware: call `next()` to defer to the following policy.
 *
 * `call` is an opaque, empty, frozen identity of ONE service call: the checks that call makes with
 * its access memo share it (one memo per workspace and `db`), and no other call ever sees the same
 * object. Checks the call makes without its memo do not get it. A policy may use it as the key of a
 * `WeakMap` to remember what it read during that call, and never beyond it (no answer outlives the
 * call that asked). It is absent from a lone check: then there is nothing to remember.
 */
export type Policy = (
	q: {
		ctx: Ctx;
		actor: Actor;
		action: Action;
		resource: Resource;
		call?: object;
	},
	next: () => Promise<boolean>,
) => Promise<boolean>;

export interface PasswordHasher {
	hash(pw: string): Promise<string>;
	verify(pw: string, stored: string): Promise<boolean>;
}

export interface MailMessage {
	to: string;
	subject: string;
	text: string;
	html: string;
	/** Extra headers (`List-Unsubscribe`…); the adapter keeps each value on one line. */
	headers?: Record<string, string>;
}

export interface Mailer {
	send(msg: MailMessage): Promise<void>;
	/**
	 * Whether a configuration is in force right now. Looks at the configuration
	 * only (no network), so it may run inside a transaction: then it reads
	 * through that transaction's `db`. Ask `mailReady(ctx, db?)`.
	 */
	ready(db?: DbOrTx): Promise<boolean>;
}

/**
 * The mail configuration the environment imposes (`PULSO_SMTP_URL` and
 * `PULSO_MAIL_FROM`), described for the admin screen. Never the password.
 */
export interface MailEnv {
	host: string;
	port: number;
	security: SmtpSecurity;
	username: string | null;
	hasPassword: boolean;
	fromAddress: string;
	fromName: string | null;
}

/**
 * The part of a Web `ReadableStream<Uint8Array>` that core relies on. Core has
 * neither DOM nor Node types, so it names the shape and the server hands over
 * a real `ReadableStream`.
 */
export interface ByteStream {
	getReader(): {
		read(): Promise<{ done: boolean; value?: Uint8Array }>;
		cancel(reason?: unknown): Promise<void>;
		releaseLock(): void;
	};
	cancel(reason?: unknown): Promise<void>;
}

/**
 * The keys every `FileStore` accepts, and nothing else: a lowercase UUID, or
 * `ext/<extension id>/<UUID>` for an extension's own files (which the orphan
 * sweep, looking for bare UUIDs only, never touches).
 */
export const FILE_KEY =
	/^(?:ext\/[a-z][a-z0-9]{1,30}\/)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Where uploaded bytes live. Keys are opaque ids made by core (`FILE_KEY`); an
 * adapter must refuse any other key.
 */
export interface FileStore {
	put(key: string, data: Uint8Array): Promise<void>;
	/**
	 * Stores `body` while it arrives, never holding the whole file in memory,
	 * and resolves once the file is complete and in place with its size and its
	 * first 16 bytes (fewer for a shorter file). Rejects, leaving nothing stored
	 * and the body cancelled, with `PulsoError` `too_large` past `maxBytes`,
	 * `timeout` when the body has not ended within `deadlineMs`, `storage_full`,
	 * or `validation` for an empty body; a body that fails (the client went
	 * away) rejects with its own error.
	 */
	putStream(
		key: string,
		body: ByteStream,
		opts: { maxBytes: number; deadlineMs: number },
	): Promise<{ size: number; head: Uint8Array }>;
	/** `null` when nothing is stored under `key`. */
	get(key: string): Promise<Uint8Array | null>;
	/**
	 * The file as a Web stream plus its size, for downloads that must not hold
	 * the whole file in memory. `null` when nothing is stored under `key`.
	 * Cancelling the stream releases whatever the adapter opened for it.
	 */
	stream(key: string): Promise<{ body: ByteStream; size: number } | null>;
	/** Deleting a key that is not there is not an error. */
	delete(key: string): Promise<void>;
	/**
	 * Every stored key that starts with `prefix` (`""` = all) and when it was
	 * last written (ms since epoch). Order is not defined. Temporary or foreign
	 * entries the adapter keeps next to the files are not listed.
	 */
	list(
		prefix: string,
		/**
		 * `onePage`: a bounded look, one listing request at most where the store
		 * lists in pages (S3); a store without pages may still list it all.
		 */
		opts?: { onePage?: boolean },
	): AsyncIterable<{ key: string; modifiedAt: number }>;
}

/**
 * Where live events go once the transaction that announced them has committed.
 * Synchronous; the caller (`runTx`) guards against it throwing.
 */
export interface EventBus {
	publish(items: LiveEventItem[]): void;
}

/**
 * Symmetric encryption for secrets kept in the database (webhook secrets).
 * The adapter owns the key; a blob only decrypts with the key that made it.
 */
export interface Secrets {
	encrypt(plain: string): Promise<string>;
	/** Rejects when the blob is corrupt or was made with another key. */
	decrypt(blob: string): Promise<string>;
}

/**
 * Which transaction the running code is inside, across `await`s (the server
 * and the test harness back it with Node's `AsyncLocalStorage`; core cannot).
 * Lets `runTx` refuse at once a nested call made through a ctx captured
 * before the transaction, which would otherwise wait on itself forever.
 */
export interface TxScope {
	run<T>(tx: object, fn: () => T): T;
	current(): object | undefined;
}

/** Everything a service needs from its environment; core never reaches for globals. */
export interface Ctx {
	db: Db;
	/** Which database `db` is: services stay the same, what differs goes through `db/dialect.ts`. */
	dialect: Dialect;
	/** Current time in milliseconds since epoch. */
	now(): number;
	newId(): string;
	/** Opaque secret token (session, reset, invitation), URL-safe. */
	randomToken(): string;
	/** Lowercase hex digest. */
	sha256(s: string): Promise<string>;
	hasher: PasswordHasher;
	/**
	 * `null` when the instance can never send mail; otherwise ask
	 * `mailReady(ctx)` whether a configuration is in force right now.
	 */
	mailer: Mailer | null;
	/** Set when the environment configures mail (it wins over saved settings); absent = not. */
	mailEnv?: MailEnv | null;
	/** How long a notice waits in the outbox for others to join it; default `NOTICE_DELAY_MS`. */
	mailDelayMs?: number;
	files: FileStore;
	secrets: Secrets;
	/** Receives announced live events after their transaction commits. */
	bus: EventBus;
	/** One-line operational warnings (never user-facing). */
	log: { warn(message: string): void };
	policies: Policy[];
	/** Where an extension plugs in; `emptyHooks()` without one. */
	hooks: ExtensionHooks;
	/** Absent: a nested `runTx` through a captured ctx is not detected (and hangs). */
	txScope?: TxScope;
	publicUrl: string;
	version: string;
	providers: { google: boolean; github: boolean };
}
