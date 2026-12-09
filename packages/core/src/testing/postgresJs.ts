import { addProbe, type StatementProbe } from "./probe";

// A postgres-js pool for the test harness (OCICAT_TEST_DB=postgres): the
// client the server uses, watched so that countQueries sees every statement.
// drizzle sends them with `unsafe`, opens transactions with `begin` and
// savepoints with `savepoint`; the client those two hand to their callback is
// watched too, as "inside a transaction".

type Fn = (...args: unknown[]) => unknown;

const sqlOf = (args: unknown[]): string =>
	typeof args[0] === "string" ? args[0] : "";

function watched<T extends object>(
	client: T,
	probe: StatementProbe,
	inTx: boolean,
): T {
	return new Proxy(client, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target);
			if (typeof value !== "function") return value;
			if (prop === "unsafe")
				return (...args: unknown[]) => {
					probe.onStatement?.(inTx, sqlOf(args));
					return (value as Fn).apply(target, args);
				};
			if (prop === "begin" || prop === "savepoint")
				return (...args: unknown[]) => {
					// begin(options?, callback) and savepoint(name?, callback).
					const at = args.findIndex((a) => typeof a === "function");
					if (at >= 0) {
						const callback = args[at] as (sql: object) => unknown;
						args[at] = (sql: object) => callback(watched(sql, probe, true));
					}
					return (value as Fn).apply(target, args);
				};
			return (value as Fn).bind(target);
		},
	});
}

/** `client` (a postgres-js Sql) with a probe countQueries can listen to. */
export function watchPostgresJs<T extends object>(client: T): T {
	const probe: StatementProbe = { onStatement: null };
	const proxy = watched(client, probe, false);
	addProbe(proxy, probe);
	return proxy;
}
