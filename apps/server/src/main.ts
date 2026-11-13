import { PulsoError } from "@cactusdeck/pulso-shared";
import { serve } from "@hono/node-server";
import { ConfigError, loadConfig } from "./config";
import { buildCtx } from "./ctx";
import { openDatabase } from "./db";
import { createApp } from "./http/app";

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

async function main(): Promise<void> {
	const config = (() => {
		try {
			return loadConfig(process.env);
		} catch (err) {
			if (err instanceof ConfigError) return fail(err.message);
			throw err;
		}
	})();

	const database = await openDatabase(config).catch((err: unknown) => {
		if (err instanceof PulsoError) return fail(err.message);
		throw err;
	});
	const ctx = buildCtx(config, database.db);
	const app = createApp({ ctx, config });

	const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
		console.log(
			`Pulso ${ctx.version} escuchando en el puerto ${info.port} (${config.publicUrl})`,
		);
	});

	let stopping = false;
	const shutdown = (signal: string) => {
		if (stopping) return;
		stopping = true;
		console.log(`${signal} recibido, cerrando…`);
		server.close(() => {
			database
				.close()
				.then(() => process.exit(0))
				.catch((err: unknown) => {
					console.error(err);
					process.exit(1);
				});
		});
		// Idle keep-alive connections would hold close() open.
		if ("closeIdleConnections" in server) server.closeIdleConnections();
		setTimeout(() => process.exit(1), 10_000).unref();
	};
	process.on("SIGTERM", () => shutdown("SIGTERM"));
	process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err: unknown) => {
	console.error(err);
	process.exit(1);
});
