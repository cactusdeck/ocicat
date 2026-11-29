import {
	type AdminEvent,
	DEFAULT_APP_NAME,
	type Locale,
	thrownMessage,
} from "@cactusdeck/pulso-shared";
import type { Actor, Ctx } from "./ctx";
import { queueAfterCommit } from "./db/tx";
import type { Tx } from "./db/types";
import type { TaskEventsEntry } from "./services/events";
import type { MailTemplateName } from "./services/mailTemplates";

/**
 * What a task-history listener receives, inside the transaction that wrote
 * the history, after the rows are in and before the webhooks are queued.
 * `ctx.db` is `tx`: a listener writes with it and must never call `runTx`
 * (refused at once). Throwing rolls the whole change back.
 */
export interface TaskEventsHookArgs {
	ctx: Ctx;
	tx: Tx;
	actor: Actor;
	entries: readonly TaskEventsEntry[];
	/** Set when the tasks come from an import (no webhooks, no notices). */
	imported?: true;
}

/** Like `TaskEventsHookArgs`, for an administration event (`recordAdminEvent`). */
export interface AdminEventHookArgs {
	ctx: Ctx;
	tx: Tx;
	actor: Actor;
	event: AdminEvent;
}

/** What `afterCommit` listeners receive once the transaction has committed. */
export type AfterCommitEvent =
	| {
			kind: "task";
			entries: readonly TaskEventsEntry[];
			actor: Actor;
			imported?: true;
	  }
	| { kind: "admin"; event: AdminEvent; actor: Actor };

/**
 * What core sees of an extension's brand: the app's name and the mails. The
 * mail callbacks are called outside every transaction
 * (`services/mailTemplates.ts`), and what they throw or answer wrongly leaves
 * Community's mail.
 */
export interface BrandHooks {
	/**
	 * What the app is called in what Pulso writes: mails, errors a person
	 * reads, the installation's default name. Absent = "Pulso".
	 */
	appName?: string;
	/**
	 * `appName` is the installation's name, kept current here after each commit
	 * that renames it (`installationNamed`).
	 */
	appNameIsInstallation?: boolean;
	/**
	 * The brand hides "Powered by Pulso": Pulso's mails go without "Sent with
	 * Pulso" too, unless `mailFooter` gives a line of its own.
	 */
	hidePoweredBy?: boolean;
	/** In place of "Sent with Pulso", as text; `null` = no footer. */
	mailFooter?: (locale: Locale) => string | null;
	/**
	 * A whole mail in place of Community's; `null` = Community's. `vars`
	 * (`MailTemplateVars`) are plain text, not HTML, and carry one-time links.
	 */
	mail?: (q: {
		template: MailTemplateName;
		locale: Locale;
		vars: Record<string, string>;
	}) => Promise<{ subject: string; html: string; text: string } | null>;
}

/**
 * Where an extension plugs into core. Empty without one, and then costs
 * nothing. The arrays are copy-on-write: whoever changes them replaces the
 * array (inside `runTx`, so no transaction is in flight) and never mutates it,
 * and a writer reads each list once when it starts.
 */
export interface ExtensionHooks {
	/** Inside the transaction; see `TaskEventsHookArgs`. */
	taskEvents: Array<(a: TaskEventsHookArgs) => Promise<void>>;
	/** Inside the transaction; see `AdminEventHookArgs`. */
	adminEvents: Array<(a: AdminEventHookArgs) => Promise<void>>;
	/**
	 * After the commit, in order, outside the write queue (a listener may call
	 * `runTx`). A failure is only logged; it never undoes the change.
	 */
	afterCommit: Array<(e: AfterCommitEvent) => Promise<void>>;
	/**
	 * `ext.*` actions a token may perform: `read` with any scope, `write` with
	 * scope `write`, always within the token's workspace and project list (with
	 * a list, a `write` needs a project resource on it). Never on the instance.
	 * Anything that does not start with `ext.` is ignored.
	 */
	tokenActions: { read: ReadonlySet<string>; write: ReadonlySet<string> };
	/** The extension's brand, as far as core goes; `null` without one. */
	brand: BrandHooks | null;
	/**
	 * The id of the extension plugged in now, or `null`. The host changes it
	 * inside the transaction that plugs or swaps one, so replacing an extension
	 * by one with the same id never shows `null` in between. A workspace's
	 * token write pause holds while this is not the id that set it
	 * (`services/tokenWriteGuard.ts`).
	 */
	extensionId: string | null;
}

/** Hooks with nothing plugged in. */
export function emptyHooks(): ExtensionHooks {
	return {
		taskEvents: [],
		adminEvents: [],
		afterCommit: [],
		tokenActions: { read: new Set(), write: new Set() },
		brand: null,
		extensionId: null,
	};
}

/** `ctx` reading and writing through `tx`: what listeners receive. */
export function txCtx(ctx: Ctx, tx: Tx): Ctx {
	return ctx.db === tx ? ctx : ({ ...ctx, db: tx } as Ctx);
}

/**
 * Queues `listeners` (a list read when the writer started) for after the
 * commit of `tx`, in order; one that fails is logged and the next still runs.
 */
export function queueAfterCommitListeners(
	ctx: Ctx,
	tx: Tx,
	listeners: ExtensionHooks["afterCommit"],
	event: AfterCommitEvent,
): void {
	if (listeners.length === 0) return;
	queueAfterCommit(tx, async () => {
		for (const listener of listeners) {
			try {
				await listener(event);
			} catch (e) {
				ctx.log.warn(`an afterCommit listener failed: ${thrownMessage(e)}`);
			}
		}
	});
}

/** What the app is called: the extension's brand, else "Pulso". */
export function appNameOf(ctx: { hooks?: ExtensionHooks }): string {
	return ctx.hooks?.brand?.appName ?? DEFAULT_APP_NAME;
}

/**
 * What an installation is called until it is named: the app's name when the
 * extension gives one of its own, else "Pulso" (also when the app is named
 * after the installation, which has no name yet).
 */
export function defaultInstallationName(ctx: {
	hooks?: ExtensionHooks;
}): string {
	const brand = ctx.hooks?.brand;
	return brand?.appName !== undefined && !brand.appNameIsInstallation
		? brand.appName
		: DEFAULT_APP_NAME;
}

/**
 * Once `tx` commits with the installation named `name`, an app named after
 * the installation is called that. Read when that work runs, so an extension
 * swapped meanwhile is never touched.
 */
export function installationNamed(ctx: Ctx, tx: Tx, name: string): void {
	queueAfterCommit(tx, async () => {
		const brand = ctx.hooks.brand;
		if (brand?.appNameIsInstallation) brand.appName = name;
	});
}
