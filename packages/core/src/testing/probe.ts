// What countQueries listens to on the PostgreSQL clients of the test harness
// (a guarded PGlite or a watched postgres-js pool): libSQL is counted by
// wrapping its client instead.

/** Watches the statements a harness client sends; set by countQueries. */
export type StatementProbe = {
	onStatement: ((inTx: boolean, sql: string) => void) | null;
};

const probes = new WeakMap<object, StatementProbe>();

/** Makes `probe` the one of `client` (the object drizzle holds as `$client`). */
export function addProbe(client: object, probe: StatementProbe): void {
	probes.set(client, probe);
}

/** The probe of a harness PostgreSQL client, or undefined for any other client. */
export function statementProbe(client: unknown): StatementProbe | undefined {
	return (typeof client === "object" || typeof client === "function") &&
		client !== null
		? probes.get(client)
		: undefined;
}
