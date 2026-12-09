import { z } from "zod";
import { WebhookPause } from "./agent";
import { isValidWebhookUrl } from "./oauth";

/**
 * Workspace webhooks: what an admin can subscribe an address to. `ping` is not
 * one of them: it only goes out when someone presses "Probar".
 */
export const WEBHOOK_EVENTS = [
	"task.created",
	/** With `changes`: the fields that changed (one delivery per task and change). */
	"task.updated",
	"task.status_changed",
	"task.deleted",
	"task.restored",
	"comment.created",
] as const;
export const WebhookEvent = z.enum(WEBHOOK_EVENTS);
export type WebhookEvent = z.infer<typeof WebhookEvent>;

export const WebhookDeliveryEvent = z.enum([...WEBHOOK_EVENTS, "ping"]);
export type WebhookDeliveryEvent = z.infer<typeof WebhookDeliveryEvent>;

export const WEBHOOKS_PER_WORKSPACE = 20;
/** Deliveries kept (and listed) per webhook. */
export const WEBHOOK_HISTORY = 50;
/** Projects one webhook may be limited to. */
export const WEBHOOK_PROJECTS_MAX = 200;

/**
 * The names `task.updated` lists in `changes`: a history kind as is, or the
 * group it belongs to (assignees, labels, relations, attachments, fields,
 * links).
 */
export const WEBHOOK_CHANGES = [
	"title",
	"description",
	"status",
	"priority",
	"estimate",
	"start_date",
	"due_date",
	"parent",
	"type",
	"epic",
	"cycle",
	"milestone",
	"assignees",
	"labels",
	"relations",
	"attachments",
	"fields",
	/** A pull request or commit linked from GitHub, or one that changed state. */
	"links",
] as const;
export type WebhookChange = (typeof WEBHOOK_CHANGES)[number];

export const WebhookDTO = z.object({
	id: z.string(),
	url: z.string(),
	events: z.array(WebhookEvent),
	/** `null` = every project of the workspace (also the ones created later). */
	projectIds: z.array(z.string()).nullable(),
	/** Turned off by an admin ("Pausar"); `pausedReason` says when Ocicat stopped it. */
	active: z.boolean(),
	/** Why deliveries stopped on their own: 10 failures in a row, or a secret the installation key cannot read (rotate it). */
	pausedReason: WebhookPause.nullable(),
	/** The address is marked as a local-network one (only an installation admin sets it). */
	allowPrivate: z.boolean(),
	/** Last HTTP status; `0` when nothing answered. */
	lastStatus: z.number().nullable(),
	lastAt: z.number().nullable(),
	/** Whose permissions build each body; `null` once that person is gone (deliveries are then skipped). */
	createdBy: z.string().nullable(),
	createdAt: z.number(),
});
export type WebhookDTO = z.infer<typeof WebhookDTO>;

const WebhookUrl = z.string().max(2000).refine(isValidWebhookUrl, {
	message: "Use an http or https address without credentials or fragment",
});
const WebhookEvents = z
	.array(WebhookEvent)
	.min(1)
	.max(WEBHOOK_EVENTS.length)
	.transform((list) => [...new Set(list)]);
const WebhookProjects = z
	.array(z.string().min(1))
	.min(1)
	.max(WEBHOOK_PROJECTS_MAX)
	.transform((list) => [...new Set(list)])
	.nullable();

export const CreateWebhookInput = z.object({
	url: WebhookUrl,
	events: WebhookEvents,
	/** Absent or `null`: every project. */
	projectIds: WebhookProjects.optional(),
	/** "Local network": allows http and private addresses; only an installation admin may set it. */
	allowPrivate: z.boolean().optional(),
});
export type CreateWebhookInput = z.input<typeof CreateWebhookInput>;

export const UpdateWebhookInput = z
	.object({
		url: WebhookUrl.optional(),
		events: WebhookEvents.optional(),
		projectIds: WebhookProjects.optional(),
		allowPrivate: z.boolean().optional(),
		/** `false` pauses; `true` resumes (and clears a pause Ocicat made). */
		active: z.boolean().optional(),
		/** Makes a new secret, returned once. */
		rotateSecret: z.literal(true).optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateWebhookInput = z.input<typeof UpdateWebhookInput>;

export const WebhookDeliveryState = z.enum([
	"pending",
	"done",
	"failed",
	"skipped",
]);
export type WebhookDeliveryState = z.infer<typeof WebhookDeliveryState>;

/** One row of a webhook's history: never the body sent nor the answer's body. */
export const WebhookDeliveryDTO = z.object({
	id: z.string(),
	event: WebhookDeliveryEvent,
	state: WebhookDeliveryState,
	/** Attempts made. */
	attempt: z.number(),
	/** HTTP status of the last attempt; `null` before any, or when nothing answered (refused address, timeout, network). */
	status: z.number().nullable(),
	durationMs: z.number().nullable(),
	createdAt: z.number(),
	lastAt: z.number().nullable(),
});
export type WebhookDeliveryDTO = z.infer<typeof WebhookDeliveryDTO>;

export const CreatedWebhookDTO = z.object({
	webhook: WebhookDTO,
	/** `whsec_…`: shown here only. */
	secret: z.string(),
});
export type CreatedWebhookDTO = z.infer<typeof CreatedWebhookDTO>;
