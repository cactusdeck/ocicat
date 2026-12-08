// Zod-free limits of the live channel, shared by the server and its clients.
export const PROTOCOL_VERSION = 1;

export const MAX_CONNECTIONS_PER_USER = 10;
/** A client message above this closes the socket with 1008. */
export const MAX_CLIENT_MESSAGE_BYTES = 4096;
/** Library frame limit (`maxPayload`): anything bigger closes with 1009. */
export const MAX_FRAME_BYTES = 65_536;
export const CLIENT_MESSAGES_PER_10S = 20;
export const MAX_PRESENCE_SCOPES = 4;

export const HEARTBEAT_MS = 30_000;
export const DEAD_AFTER_MS = 60_000;
export const REVALIDATE_MS = 60_000;
/** Pending bytes per connection; beyond this the socket closes with 1013. */
export const MAX_OUTBOX_BYTES = 262_144;
export const PRESENCE_TTL_MS = 60_000;

export const NOTIFICATION_KINDS = [
	"mention",
	"assigned",
	"comment",
	"status",
	/** A task created in a project the person follows. */
	"created",
] as const;
