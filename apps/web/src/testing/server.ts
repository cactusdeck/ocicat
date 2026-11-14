import { setupServer } from "msw/node";
import { type FakeDb, handlersFor, makeDb } from "./handlers";
import { createFakeRealtime, defaultRealtime } from "./realtimeHandlers";

// Every screen under the shell opens the live channel: by default it only says `hello`.
export const server = setupServer(defaultRealtime.handler);

/** Installs a fresh fake backend for the current test and returns it for seeding and assertions. */
export function installFakeApi(over: Partial<FakeDb> = {}): FakeDb {
	const db = makeDb(over);
	server.use(...handlersFor(db));
	return db;
}

/** Swaps the default live channel for one the test drives (`event`, `bye`, `drop`, `received`…). */
export function installRealtime() {
	const realtime = createFakeRealtime();
	defaultRealtime.mute();
	server.use(realtime.handler);
	return realtime;
}
