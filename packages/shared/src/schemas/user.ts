import { z } from "zod";
import { NOTIFICATION_KINDS } from "../realtimeLimits";
import { ContentWidth, Density, Locale, TaskView, ThemePref } from "./common";

const Kind = z.enum(NOTIFICATION_KINDS);

/** The hour (0–23, in the installation's time zone) the daily digest goes out. */
export const DigestHour = z.number().int().min(0).max(23);

/**
 * What reaches a person by mail. The inbox always gets everything; `email`
 * says which kinds of notice are also mailed, `digest` whether the daily
 * summary goes out and at what hour.
 */
export const NotifyPrefs = z.object({
	email: z.record(Kind, z.boolean()),
	digest: z.object({ enabled: z.boolean(), hour: DigestHour }),
});
export type NotifyPrefs = z.infer<typeof NotifyPrefs>;

/** Mail for mentions and assignments; comments, status changes and new tasks only in the inbox; no digest. */
export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
	email: {
		mention: true,
		assigned: true,
		comment: false,
		status: false,
		created: false,
	},
	digest: { enabled: false, hour: 8 },
};

/** A change to some of the preferences; what is left out stays as it is. */
export const NotifyPrefsPatch = z.strictObject({
	email: z.partialRecord(Kind, z.boolean()).optional(),
	digest: z
		.strictObject({
			enabled: z.boolean().optional(),
			hour: DigestHour.optional(),
		})
		.optional(),
});
export type NotifyPrefsPatch = z.infer<typeof NotifyPrefsPatch>;

export const UserDTO = z.object({
	id: z.string(),
	kind: z.enum(["person", "agent"]),
	email: z.string().nullable(),
	name: z.string(),
	avatarUrl: z.string().nullable(),
	locale: Locale,
	theme: ThemePref,
	density: Density,
	contentWidth: ContentWidth,
	taskView: TaskView,
	isInstanceAdmin: z.boolean(),
	disabled: z.boolean(),
	/** Whether the email was ever proven to belong to the person. */
	emailVerified: z.boolean(),
});
export type UserDTO = z.infer<typeof UserDTO>;

/** The signed-in person's own view: only they learn whether they have a password. */
export const MeUserDTO = UserDTO.extend({
	/** False for people who only sign in with Google or GitHub. */
	hasPassword: z.boolean(),
	/** Only the person sees them (not the instance admin's list, not a token). */
	notifyPrefs: NotifyPrefs,
});
export type MeUserDTO = z.infer<typeof MeUserDTO>;
