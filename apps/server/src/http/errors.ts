import { HTTP_STATUS, PulsoError } from "@cactusdeck/pulso-shared";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

type ErrorBody = {
	error: { code: string; message: string; details?: Record<string, unknown> };
};

export function errorBody(
	code: string,
	message: string,
	details?: Record<string, unknown>,
): ErrorBody {
	return { error: { code, message, ...(details ? { details } : {}) } };
}

// Duck-typed so the server needs no direct dependency on (and no second copy of) zod.
function zodIssues(err: unknown): unknown[] | null {
	if (
		err instanceof Error &&
		err.name === "ZodError" &&
		Array.isArray((err as { issues?: unknown }).issues)
	) {
		return (err as unknown as { issues: unknown[] }).issues;
	}
	return null;
}

export function notFound(c: Context): Response {
	return c.json(errorBody("not_found", "Ruta no encontrada"), 404);
}

/** `app.onError` handler: PulsoError and ZodError are expected, anything else is a 500. */
export function handleError(err: unknown, c: Context): Response {
	if (err instanceof PulsoError) {
		return c.json(
			errorBody(err.code, err.message, err.details),
			HTTP_STATUS[err.code] as ContentfulStatusCode,
		);
	}
	const issues = zodIssues(err);
	if (issues) {
		return c.json(
			errorBody("validation", "Hay datos que no son válidos", { issues }),
			422,
		);
	}
	console.error(
		`[pulso] unhandled error on ${c.req.method} ${c.req.path}: ${err instanceof Error ? err.message : String(err)}`,
		err instanceof Error ? err.stack : "",
	);
	return c.json(
		errorBody("internal", "Algo salió mal. Inténtalo de nuevo."),
		500,
	);
}
