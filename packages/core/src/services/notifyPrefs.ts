import {
	DEFAULT_NOTIFY_PREFS,
	NOTIFICATION_KINDS,
	type NotificationKind,
	type NotifyPrefs,
	type NotifyPrefsPatch,
} from "@cactusdeck/pulso-shared";
import type { users } from "../db/schema";

/**
 * A person's notification preferences, as stored: which notice kinds are also
 * mailed (`users.notify_prefs`, JSON) and the daily digest (`digest_enabled`,
 * `digest_hour`, columns the digest job can filter on). The inbox always gets
 * everything; nothing here turns it off.
 */

type PrefsColumns = Pick<
	typeof users.$inferSelect,
	"notifyPrefs" | "digestEnabled" | "digestHour"
>;

type EmailPrefs = NotifyPrefs["email"];

/**
 * The preference columns of a new account: the defaults (as the database
 * fills them), and no digest processed yet.
 */
export const NEW_USER_NOTIFY_PREFS: PrefsColumns &
	Pick<typeof users.$inferSelect, "digestLastSentOn"> = {
	notifyPrefs: null,
	digestEnabled: DEFAULT_NOTIFY_PREFS.digest.enabled,
	digestHour: DEFAULT_NOTIFY_PREFS.digest.hour,
	digestLastSentOn: null,
};

/** The saved mail choices, each kind completed with its default (NULL, garbage or a kind added later). */
function emailPrefsOf(raw: string | null): EmailPrefs {
	let saved: unknown = null;
	if (raw !== null)
		try {
			saved = (JSON.parse(raw) as { email?: unknown } | null)?.email;
		} catch {
			saved = null;
		}
	const out = { ...DEFAULT_NOTIFY_PREFS.email };
	if (saved && typeof saved === "object")
		for (const kind of NOTIFICATION_KINDS) {
			const v = (saved as Record<string, unknown>)[kind];
			if (typeof v === "boolean") out[kind] = v;
		}
	return out;
}

export function notifyPrefsOf(row: PrefsColumns): NotifyPrefs {
	return {
		email: emailPrefsOf(row.notifyPrefs),
		digest: { enabled: row.digestEnabled, hour: row.digestHour },
	};
}

/** Whether notices of `kind` are mailed to this person (their preference only). */
export function wantsMail(
	row: Pick<PrefsColumns, "notifyPrefs">,
	kind: NotificationKind,
): boolean {
	return emailPrefsOf(row.notifyPrefs)[kind];
}

/** The columns to write for `patch` laid over what is saved: what it leaves out keeps its value. */
export function mergeNotifyPrefs(
	row: PrefsColumns,
	patch: NotifyPrefsPatch,
): PrefsColumns {
	const current = notifyPrefsOf(row);
	return {
		notifyPrefs: JSON.stringify({
			email: { ...current.email, ...patch.email },
		}),
		digestEnabled: patch.digest?.enabled ?? current.digest.enabled,
		digestHour: patch.digest?.hour ?? current.digest.hour,
	};
}
