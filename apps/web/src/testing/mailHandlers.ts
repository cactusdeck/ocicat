import {
	ClearSmtpSettingsInput,
	SaveSmtpSettingsInput,
	type SmtpSettingsDTO,
	type SmtpTestResult,
	type UserDTO,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";
/** The server's limit on test mails: 5 per admin every 15 minutes. */
const TESTS_PER_WINDOW = 5;

type Described = Omit<SmtpSettingsDTO, "source">;

/** The installation's outgoing mail as the fake server keeps it. */
export interface FakeMail {
	/** What `PULSO_SMTP_URL` describes (never its password); while set it wins over `saved`. */
	env: Described | null;
	/** What the admin saved. The real server encrypts the password; the fake keeps it to tell `hasPassword`. */
	saved:
		| (Omit<Described, "hasPassword"> & {
				password: string | null;
		  })
		| null;
	/** What a test mail answers when there is mail and an address (the fake sends nothing). */
	test: SmtpTestResult;
	/** Test mails asked for in the current window (the 6th is 429). */
	testHits: number;
}

export const makeFakeMail = (over: Partial<FakeMail> = {}): FakeMail => ({
	env: null,
	saved: null,
	test: { ok: true },
	testHits: 0,
	...over,
});

export interface MailHandlerHelpers {
	err(
		status: number,
		code: string,
		message: string,
		details?: unknown,
	): Response;
	rec(
		method: string,
		request: Request,
	): Promise<Record<string, unknown> | undefined>;
	failure(method: string, path: string): Response | null;
	me(): UserDTO | null;
	unauth(): Response;
	forbidden(): Response;
}

const NONE: SmtpSettingsDTO = {
	source: "none",
	host: null,
	port: null,
	security: null,
	username: null,
	hasPassword: false,
	fromAddress: null,
	fromName: null,
};

/** The words of `sendTestMail` on the server, in the admin's language. */
const TEST_WORDS = {
	es: {
		noMail: "No hay ningún servidor de correo configurado.",
		noAddress: "Tu cuenta no tiene dirección de correo.",
	},
	en: {
		noMail: "No mail server is configured.",
		noAddress: "Your account has no email address.",
	},
};

interface Issue {
	path: PropertyKey[];
	message: string;
}

/**
 * «Administración → Correo», in the server's order of checks (`routes/mail.ts`, `mailSettings.ts`):
 * session (401), installation admin (403), the environment (409 on save), then the input (422).
 * Saving or clearing moves `instance.mail`, as `InstanceDTO.mail` follows the configuration.
 */
export function mailHandlers(db: FakeDb, h: MailHandlerHelpers) {
	const dto = (): SmtpSettingsDTO => {
		if (db.mail.env) return { source: "env", ...db.mail.env };
		if (!db.mail.saved) return NONE;
		const { password, ...rest } = db.mail.saved;
		return { source: "settings", ...rest, hasPassword: password !== null };
	};
	const gate = () => {
		const user = h.me();
		if (!user) return { reply: h.unauth() };
		if (!user.isInstanceAdmin) return { reply: h.forbidden() };
		return { user };
	};
	/** `parseInput` on the server: the first issue names the field. */
	const invalid = (issues: Issue[]) => {
		const first = issues[0];
		const field = first?.path.map(String).join(".");
		return h.err(
			422,
			"validation",
			`Valor no válido${field ? ` en «${field}»` : ""}: ${first?.message ?? ""}`.trim(),
			{ field },
		);
	};

	return [
		http.get(`${BASE}/admin/mail`, () => {
			const g = gate();
			if ("reply" in g) return g.reply;
			db.reads.push("/admin/mail");
			return HttpResponse.json(dto());
		}),
		http.put(`${BASE}/admin/mail`, async ({ request }) => {
			const g = gate();
			if ("reply" in g) return g.reply;
			const body = await h.rec("PUT", request);
			if (db.mail.env)
				return h.err(
					409,
					"conflict",
					"El correo lo configura el entorno (PULSO_SMTP_URL): cámbialo allí.",
				);
			const bad = h.failure("PUT", "/admin/mail");
			if (bad) return bad;
			if (body?.clear !== undefined) {
				const parsed = ClearSmtpSettingsInput.safeParse(body);
				if (!parsed.success) return invalid(parsed.error.issues);
				db.mail.saved = null;
			} else {
				const parsed = SaveSmtpSettingsInput.safeParse(body);
				if (!parsed.success) return invalid(parsed.error.issues);
				const data = parsed.data;
				db.mail.saved = {
					host: data.host,
					port: data.port,
					security: data.security,
					username: data.username ?? null,
					password:
						data.password === undefined
							? (db.mail.saved?.password ?? null)
							: data.password,
					fromAddress: data.fromAddress,
					fromName: data.fromName ?? null,
				};
			}
			db.instance = { ...db.instance, mail: db.mail.saved !== null };
			return HttpResponse.json(dto());
		}),
		http.post(`${BASE}/admin/mail/test`, async ({ request }) => {
			const g = gate();
			if ("reply" in g) return g.reply;
			// Permission first: only an admin's attempts count against the limit.
			if (db.mail.testHits >= TESTS_PER_WINDOW)
				return h.err(
					429,
					"rate_limited",
					"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					{ retryAfterSeconds: 900 },
				);
			db.mail.testHits++;
			await h.rec("POST", request);
			const words = TEST_WORDS[g.user.locale === "en" ? "en" : "es"];
			const answer: SmtpTestResult =
				dto().source === "none"
					? { ok: false, error: words.noMail }
					: !g.user.email
						? { ok: false, error: words.noAddress }
						: db.mail.test;
			return HttpResponse.json(answer);
		}),
	];
}
