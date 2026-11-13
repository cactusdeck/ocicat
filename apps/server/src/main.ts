import { existsSync } from "node:fs";
import { PulsoError } from "@cactusdeck/pulso-shared";
import { serve } from "@hono/node-server";
import { ConfigError, loadConfig } from "./config";
import { buildCtx } from "./ctx";
import { BootError, openDatabase } from "./db";
import { createApp } from "./http/app";
import { listenErrorMessage } from "./listenError";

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
		if (err instanceof PulsoError || err instanceof BootError)
			return fail(err.message);
		throw err;
	});
	if (config.webDir && !existsSync(config.webDir)) {
		console.error(
			`Aviso: PULSO_WEB_DIR apunta a una carpeta que no existe (${config.webDir}); se sirve solo la API.`,
		);
	}
	const ctx = buildCtx(config, database.db);
	const app = createApp({ ctx, config });

	const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
		console.log(
			`Pulso ${ctx.version} escuchando en el puerto ${info.port} (${config.publicUrl})`,
		);
	});

	server.on("error", (err: unknown) => {
		const message = listenErrorMessage(err, config.port);
		database
			.close()
			.catch(() => {})
			.finally(() => {
				if (message) return fail(message);
				console.error(err);
				process.exit(1);
			});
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
