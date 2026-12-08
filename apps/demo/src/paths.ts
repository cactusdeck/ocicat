// The demo's own requests, which the real server does not have. The page and
// the worker share only these names.
export const DEMO_PATH = "/__demo/";
export const MAIL_PATH = "/__demo/mail";
export const TEAMMATE_PATH = "/__demo/teammate";
export const AGENT_PATH = "/__demo/agent";
/** Answered by the worker itself: it also picks the seed's language. */
export const RESET_PATH = "/__demo/reset";
