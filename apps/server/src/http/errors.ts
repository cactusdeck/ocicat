import {
	HTTP_STATUS,
	PulsoError,
	thrownMessage,
	thrownStack,
} from "@cactusdeck/pulso-shared";
import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { BadRequestBody } from "./body";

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

function httpExceptionResponse(err: HTTPException, c: Context): Response {
	if (err.status === 413) {
		return c.json(
			errorBody("too_large", "La petición es demasiado grande"),
			413,
		);
	}
	if (err.status === 408) {
		return c.json(
			errorBody(
				"timeout",
				"La subida tardó demasiado en llegar. Inténtalo de nuevo.",
			),
			408,
		);
	}
	if (err.status === 400) {
		const message = /json/i.test(err.message)
			? "El cuerpo de la petición no es JSON válido"
			: "La petición no es válida";
		return c.json(errorBody("validation", message), 422);
	}
	const code =
		err.status === 401
			? "unauthenticated"
			: err.status === 403
				? "forbidden"
				: err.status === 404
					? "not_found"
					: err.status < 500
						? "validation"
						: "internal";
	if (code === "internal") {
		console.error(`[pulso] http exception ${err.status}: ${err.message}`);
		return c.json(
			errorBody("internal", "Algo salió mal. Inténtalo de nuevo."),
			err.status as ContentfulStatusCode,
		);
	}
	return c.json(
		errorBody(code, err.message || "Petición no válida"),
		err.status as ContentfulStatusCode,
	);
}

/**
 * The segment after these carries a token: the API routes
 * (`/invitations/by-token/:token`, `/unsubscribe/:token`,
 * `/public/boards/:token`) and the web pages that hold one (`/invite`,
 * `/reset`, `/verify-email`, `/unsubscribe`, `/public`). `/public/boards/…`
 * is the API's: its token is the segment after `boards`.
 */
const TOKEN_SEGMENT =
	/\/(by-token|invite|reset|verify-email|unsubscribe|boards|public)\/(?!boards\/)[^/]+/g;

/** `path` fit for a log line: a one-time token is never written. */
function redactPath(path: string): string {
	return path.replace(TOKEN_SEGMENT, "/$1/[token]");
}

function internalError(c: Context): Response {
	return c.json(
		errorBody("internal", "Algo salió mal. Inténtalo de nuevo."),
		500,
	);
}

/**
 * `app.onError` handler: PulsoError and ZodError are expected, anything else
 * is a 500. Never throws: what a module threw may fail whoever reads it, and
 * the Node listener sends the text of an error that escapes.
 */
export function handleError(err: unknown, c: Context): Response {
	try {
		return answerError(err, c);
	} catch (failed) {
		// Both, read only through what cannot throw: the error, and why answering it failed.
		console.error(
			`[pulso] unhandled error on ${c.req.method} ${redactPath(c.req.path)}: ${thrownMessage(err)} (no se pudo responder: ${thrownMessage(failed)})`,
			thrownStack(err),
		);
		return internalError(c);
	}
}

/**
 * What Hono's `onError` never gets: a thrown value that is no `Error`, or
 * whose `instanceof` throws (a module's policy or route). It is answered here
 * instead of reaching the Node listener, which would send or choke on it.
 */
export const containThrown: MiddlewareHandler = async (c, next) => {
	try {
		await next();
	} catch (thrown) {
		c.res = handleError(thrown, c);
	}
};

function answerError(err: unknown, c: Context): Response {
	if (err instanceof PulsoError) {
		const wait = err.details?.retryAfterSeconds;
		if (err.code === "rate_limited" && typeof wait === "number")
			c.header("Retry-After", String(Math.max(1, Math.ceil(wait))));
		return c.json(
			errorBody(err.code, err.message, err.details),
			HTTP_STATUS[err.code] as ContentfulStatusCode,
		);
	}
	if (err instanceof HTTPException) return httpExceptionResponse(err, c);
	if (err instanceof BadRequestBody)
		return c.json(errorBody("validation", err.message), 400);
	const issues = zodIssues(err);
	if (issues) {
		return c.json(
			errorBody("validation", "Hay datos que no son válidos", { issues }),
			422,
		);
	}
	console.error(
		`[pulso] unhandled error on ${c.req.method} ${redactPath(c.req.path)}: ${thrownMessage(err)}`,
		thrownStack(err),
	);
	return internalError(c);
}
