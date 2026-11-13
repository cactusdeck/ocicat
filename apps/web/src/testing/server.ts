import { setupServer } from "msw/node";
import { type FakeDb, handlersFor, makeDb } from "./handlers";

export const server = setupServer();

/** Installs a fresh fake backend for the current test and returns it for seeding and assertions. */
export function installFakeApi(over: Partial<FakeDb> = {}): FakeDb {
	const db = makeDb(over);
	server.use(...handlersFor(db));
	return db;
}
