import { setMaxListeners } from "node:events";

// msw listens on a shared BroadcastChannel once per WebSocket connection, and one test file opens
// more than ten (reconnections, retries). The listeners go when the connection closes; this only
// keeps Node from warning about a leak that is a count, not a leak.
setMaxListeners(100);
