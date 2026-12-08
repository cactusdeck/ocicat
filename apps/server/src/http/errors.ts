import {
	DEFAULT_LOCALE,
	HTTP_STATUS,
	type Locale,
	PulsoError,
	preferredLocale,
	type Text,
	textIn,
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

/**
 * The language an error to this request is said in: its `Accept-Language`,
 * English without one. The answer says which (`Content-Language`) and that it
 * depends on the header (`Vary`), so a cache keeps one per language.
 */
export function languageOf(c: Context): Locale {
	const lang = preferredLocale(c.req.header("accept-language"));
	c.header("Content-Language", lang);
	// A route may ask first and then throw: `Vary` names the header once.
	if (!VARIES_BY_LANGUAGE.test(c.res.headers.get("vary") ?? ""))
		c.header("Vary", "Accept-Language", { append: true });
	return lang;
}

const VARIES_BY_LANGUAGE = /(?:^|,)\s*accept-language\s*(?:,|$)/i;

/**
 * An error a route answers itself (without throwing), its message in the
 * request's language.
 */
export function errorIn(
	c: Context,
	status: ContentfulStatusCode,
	code: string,
	text: Text,
	details?: Record<string, unknown>,
	headers?: Record<string, string>,
): Response {
	return c.json(
		errorBody(code, textIn(text, languageOf(c)), details),
		status,
		headers,
	);
}

/** The standard error body, its message `text` in `lang`. */
function answer(
	c: Context,
	lang: Locale,
	status: ContentfulStatusCode,
	code: string,
	text: Text | string,
	details?: Record<string, unknown>,
): Response {
	return c.json(errorBody(code, textIn(text, lang), details), status);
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
	return answer(c, languageOf(c), 404, "not_found", {
		es: "Ruta no encontrada",
		en: "Route not found",
	});
}

const SOMETHING_WENT_WRONG: Text = {
	es: "Algo salió mal. Inténtalo de nuevo.",
	en: "Something went wrong. Try again.",
};

function httpExceptionResponse(
	err: HTTPException,
	c: Context,
	lang: Locale,
): Response {
	if (err.status === 413)
		return answer(c, lang, 413, "too_large", {
			es: "La petición es demasiado grande",
			en: "The request is too large",
		});
	if (err.status === 408)
		return answer(c, lang, 408, "timeout", {
			es: "La subida tardó demasiado en llegar. Inténtalo de nuevo.",
			en: "The upload took too long to arrive. Try again.",
		});
	if (err.status === 400)
		return answer(
			c,
			lang,
			422,
			"validation",
			/json/i.test(err.message)
				? {
						es: "El cuerpo de la petición no es JSON válido",
						en: "The request body is not valid JSON",
					}
				: {
						es: "La petición no es válida",
						en: "The request is not valid",
					},
		);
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
	const status = err.status as ContentfulStatusCode;
	if (code === "internal") {
		console.error(`[pulso] http exception ${err.status}: ${err.message}`);
		return answer(c, lang, status, "internal", SOMETHING_WENT_WRONG);
	}
	// Its own message (Hono's or a library's) goes as it was thrown.
	return answer(
		c,
		lang,
		status,
		code,
		err.message || { es: "Petición no válida", en: "Invalid request" },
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

function internalError(c: Context, lang: Locale): Response {
	return answer(c, lang, 500, "internal", SOMETHING_WENT_WRONG);
}

/**
 * `app.onError` handler: PulsoError and ZodError are expected, anything else
 * is a 500. Never throws: what a module threw may fail whoever reads it, and
 * the Node listener sends the text of an error that escapes.
 */
export function handleError(err: unknown, c: Context): Response {
	let lang = DEFAULT_LOCALE;
	try {
		lang = languageOf(c);
		return answerError(err, c, lang);
	} catch (failed) {
		// Both, read only through what cannot throw: the error, and why answering it failed.
		console.error(
			`[pulso] unhandled error on ${c.req.method} ${redactPath(c.req.path)}: ${thrownMessage(err)} (no se pudo responder: ${thrownMessage(failed)})`,
			thrownStack(err),
		);
		return internalError(c, lang);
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

/**
 * The standard error body (`{ error: { code, message, details } }`), its
 * message in the request's language: `PulsoError` and `BadRequestBody` carry
 * both.
 */
function answerError(err: unknown, c: Context, lang: Locale): Response {
	if (err instanceof PulsoError) {
		const wait = err.details?.retryAfterSeconds;
		if (err.code === "rate_limited" && typeof wait === "number")
			c.header("Retry-After", String(Math.max(1, Math.ceil(wait))));
		return answer(
			c,
			lang,
			HTTP_STATUS[err.code] as ContentfulStatusCode,
			err.code,
			err.text,
			err.details,
		);
	}
	if (err instanceof HTTPException) return httpExceptionResponse(err, c, lang);
	if (err instanceof BadRequestBody)
		return answer(c, lang, 400, "validation", err.text);
	const issues = zodIssues(err);
	if (issues)
		return answer(
			c,
			lang,
			422,
			"validation",
			{ es: "Hay datos que no son válidos", en: "Some data is not valid" },
			{ issues },
		);
	console.error(
		`[pulso] unhandled error on ${c.req.method} ${redactPath(c.req.path)}: ${thrownMessage(err)}`,
		thrownStack(err),
	);
	return internalError(c, lang);
}
