import { describe, expect, it } from "vitest";
import type { MailMessage } from "../ctx";
import { runTx } from "../db/tx";
import { expectDefined } from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { MAIL_DAY, mailWorld } from "../testing/mailFixtures";
import {
	BRAND_WAIT_MS,
	loadMailBrand,
	MAIL_FOOTER_MAX,
	MAIL_TEMPLATES,
	type MailBlock,
	type MailBrand,
	type MailTemplateName,
	renderBrandedMail,
	renderMail,
} from "./mailTemplates";

// The mail seams of an extension's brand: the footer and the templates. A mail
// carries one-time links: no assertion here prints one.

const BODY: MailBlock[] = [{ kind: "paragraph", text: "Hello" }];
const BRAND: MailBrand = {
	instanceName: "Acme",
	logoUrl: null,
	accent: "#1a7f55",
	accentText: "#ffffff",
	publicUrl: "https://ocicat.test",
	footer: undefined,
};
const CREDIT = { es: "Enviado con Ocicat", en: "Sent with Ocicat" };
const CUSTOM = { subject: "Asunto", html: "<p>Custom</p>", text: "Custom" };
const SECRET = "https://ocicat.test/invite/the-secret-token";
const MARKER = "the template failed on purpose";

/** What a module could throw that cannot be read. */
function unreadable(): unknown {
	const self: object = new Proxy(
		{},
		{
			get() {
				throw self;
			},
			getPrototypeOf() {
				throw self;
			},
		},
	);
	return self;
}

/** Plugs `brand` in as the host does: in one assignment. */
function plug(ctx: TestCtx, brand: object) {
	ctx.hooks.brand = brand as NonNullable<TestCtx["hooks"]["brand"]>;
}

const invitationOf = (ctx: TestCtx, brand: MailBrand = BRAND) =>
	renderBrandedMail(
		ctx,
		"invitation",
		brand,
		"es",
		BODY,
		{},
		{ inviteUrl: SECRET, workspaceName: "Equipo", inviterName: "Ana" },
	);

const holds = (m: MailMessage, words: string) => [
	m.html.includes(words),
	m.text.includes(words),
];

describe("renderMail's footer", () => {
	it.each(["es", "en"] as const)("null: no credit at all (%s)", (locale) => {
		const { html, text } = renderMail({ ...BRAND, footer: null }, locale, BODY);
		expect(html).not.toContain(CREDIT[locale]);
		expect(text).not.toContain(CREDIT[locale]);
		expect(text).not.toContain("null");
		expect(html).not.toContain("null");
		expect(text).toContain("Acme: https://ocicat.test");
	});

	it("null keeps the unsubscribe link", () => {
		const url = "https://ocicat.test/unsubscribe/x";
		const { html, text } = renderMail({ ...BRAND, footer: null }, "es", BODY, {
			unsubscribeUrl: url,
		});
		expect(html).toContain(`href="${url}"`);
		expect(text.endsWith(`Dejar de recibir estos correos: ${url}`)).toBe(true);
		expect(html).not.toContain("<br></td>");
	});

	it("a string replaces the credit: escaped in the HTML, as is in the text", () => {
		const footer = `<img src=x onerror="a()"> & Acme\r\nCalle 1`;
		const { html, text } = renderMail({ ...BRAND, footer }, "es", BODY);
		expect(html).not.toContain("<img src=x");
		expect(html).toContain(
			"&lt;img src=x onerror=&quot;a()&quot;&gt; &amp; Acme<br>Calle 1",
		);
		expect(text).toContain(footer);
		expect(`${html}${text}`).not.toContain(CREDIT.es);
	});

	it("undefined is Community's credit", () => {
		for (const locale of ["es", "en"] as const) {
			const { html, text } = renderMail(BRAND, locale, BODY);
			expect(html).toContain(CREDIT[locale]);
			expect(text.endsWith(CREDIT[locale])).toBe(true);
		}
	});
});

describe("loadMailBrand", () => {
	it("asks the footer in the mail's language", async () => {
		const ctx = await createTestCtx();
		plug(ctx, { mailFooter: (l: string) => (l === "es" ? "Pie" : "Footer") });
		expect((await loadMailBrand(ctx, "es")).footer).toBe("Pie");
		expect((await loadMailBrand(ctx, "en")).footer).toBe("Footer");
		plug(ctx, { mailFooter: () => null });
		expect((await loadMailBrand(ctx, "es")).footer).toBeNull();
		expect(ctx.warnings).toEqual([]);
	});

	it("a blank footer is no footer", async () => {
		const ctx = await createTestCtx();
		plug(ctx, { mailFooter: () => " \n " });
		expect((await loadMailBrand(ctx, "es")).footer).toBeNull();
	});

	it("without an extension, or without its footer, nothing changes", async () => {
		const ctx = await createTestCtx();
		expect((await loadMailBrand(ctx, "es")).footer).toBeUndefined();
		plug(ctx, {});
		expect((await loadMailBrand(ctx, "es")).footer).toBeUndefined();
		expect(ctx.warnings).toEqual([]);
	});

	it.each([
		[
			"throws",
			() => {
				throw new Error(SECRET);
			},
		],
		[
			"throws what cannot be read",
			() => {
				throw unreadable();
			},
		],
		["returns nothing", () => undefined],
		["returns a number", () => 7],
		["returns an object", () => ({ toString: () => "no" })],
		["returns a promise", () => Promise.resolve("no")],
		["returns a promise that fails", () => Promise.reject(new Error(SECRET))],
		["returns what cannot be read", () => unreadable()],
	])("a footer that %s is Community's, with a warning", async (_n, footer) => {
		const ctx = await createTestCtx();
		plug(ctx, { mailFooter: footer });
		const brand = await loadMailBrand(ctx, "es");
		expect(brand.footer).toBeUndefined();
		expect(ctx.warnings).toHaveLength(1);
		expect(ctx.warnings.join().includes(SECRET)).toBe(false);
		// A promise that failed must not go unhandled.
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
});

describe("the credit, when the brand hides powered by", () => {
	it("no footer at all without one of the module's", async () => {
		const ctx = await createTestCtx();
		plug(ctx, { hidePoweredBy: true });
		expect((await loadMailBrand(ctx, "es")).footer).toBeNull();
		expect(ctx.warnings).toEqual([]);
	});

	it("the module's footer still wins", async () => {
		const ctx = await createTestCtx();
		plug(ctx, { hidePoweredBy: true, mailFooter: () => "Acme footer" });
		expect((await loadMailBrand(ctx, "es")).footer).toBe("Acme footer");
	});

	it("a footer that fails falls back to no credit, with a warning", async () => {
		const ctx = await createTestCtx();
		plug(ctx, {
			hidePoweredBy: true,
			mailFooter: () => {
				throw new Error(MARKER);
			},
		});
		expect((await loadMailBrand(ctx, "es")).footer).toBeNull();
		expect(ctx.warnings.length).toBe(1);
	});

	it.each(MAIL_TEMPLATES)("%s: goes out without it", async (name) => {
		const w = await mailWorld("en");
		plug(w.ctx, { hidePoweredBy: true });
		expect(holds(await w.send[name](), CREDIT.en)).toEqual([false, false]);
	});
});

describe("the footer's size", () => {
	it("takes up to MAIL_FOOTER_MAX characters", async () => {
		const ctx = await createTestCtx();
		const footer = "p".repeat(MAIL_FOOTER_MAX);
		plug(ctx, { mailFooter: () => footer });
		expect((await loadMailBrand(ctx, "es")).footer === footer).toBe(true);
		expect(ctx.warnings).toEqual([]);
	});

	it.each([
		[undefined, "Community's credit"],
		[true, "no credit"],
	] as const)(
		"over it (hidden %s): %s, with one warning",
		async (hide, _what) => {
			const ctx = await createTestCtx();
			plug(ctx, {
				...(hide ? { hidePoweredBy: true } : {}),
				mailFooter: () => "p".repeat(MAIL_FOOTER_MAX + 1),
			});
			expect((await loadMailBrand(ctx, "es")).footer).toBe(
				hide ? null : undefined,
			);
			expect(ctx.warnings.length).toBe(1);
		},
	);
});

describe("the vars of a template", () => {
	it("are built only when the module has a template", async () => {
		const ctx = await createTestCtx();
		let built = 0;
		const vars = () => {
			built++;
			return { inviteUrl: SECRET, workspaceName: "E", inviterName: "Ana" };
		};
		await renderBrandedMail(ctx, "invitation", BRAND, "es", BODY, {}, vars);
		plug(ctx, { mailFooter: () => null });
		await renderBrandedMail(ctx, "invitation", BRAND, "es", BODY, {}, vars);
		expect(built).toBe(0);
		let seen = false;
		plug(ctx, {
			mail: async (q: { vars: Record<string, string> }) => {
				seen = q.vars.workspaceName === "E";
				return null;
			},
		});
		await renderBrandedMail(ctx, "invitation", BRAND, "es", BODY, {}, vars);
		expect([built, seen]).toEqual([1, true]);
	});
});

describe("renderBrandedMail", () => {
	it("the module's mail replaces subject, HTML and text", async () => {
		const ctx = await createTestCtx();
		plug(ctx, { mail: async () => CUSTOM });
		expect(await invitationOf(ctx)).toEqual(CUSTOM);
		expect(ctx.warnings).toEqual([]);
	});

	it("without an extension it is renderMail's, with no subject and no warning", async () => {
		const ctx = await createTestCtx();
		expect(await invitationOf(ctx)).toEqual(renderMail(BRAND, "es", BODY));
		plug(ctx, { mailFooter: () => null });
		expect(await invitationOf(ctx)).toEqual(renderMail(BRAND, "es", BODY));
		expect(ctx.warnings).toEqual([]);
	});

	it("null is Community's mail, with the brand's footer, and no warning", async () => {
		const ctx = await createTestCtx();
		plug(ctx, { mail: async () => null });
		const brand = { ...BRAND, footer: "Acme footer" };
		expect(await invitationOf(ctx, brand)).toEqual(
			renderMail(brand, "es", BODY),
		);
		expect(ctx.warnings).toEqual([]);
	});

	it.each([
		["a subject over 200 characters", { subject: "a".repeat(201) }],
		[
			"a subject that is over 200 once on one line",
			{ subject: `${"a ".repeat(100)}\r\nb` },
		],
		["HTML over 1,000,000 characters", { html: "a".repeat(1_000_001) }],
		["text over 1,000,000 characters", { text: "a".repeat(1_000_001) }],
	])("%s is Community's mail, with one warning", async (_n, over) => {
		const ctx = await createTestCtx();
		plug(ctx, { mail: async () => ({ ...CUSTOM, ...over }) });
		expect(await invitationOf(ctx)).toEqual(renderMail(BRAND, "es", BODY));
		expect(ctx.warnings.length).toBe(1);
	});

	it("takes up to the caps", async () => {
		const ctx = await createTestCtx();
		const at = {
			subject: "a".repeat(200),
			html: "h".repeat(1_000_000),
			text: "t".repeat(1_000_000),
		};
		plug(ctx, { mail: async () => at });
		const mail = await invitationOf(ctx);
		expect([
			mail.subject,
			mail.html === at.html,
			mail.text === at.text,
		]).toEqual([at.subject, true, true]);
	});

	it.each([
		[
			"throws at once",
			() => {
				throw new Error(SECRET);
			},
		],
		["rejects", () => Promise.reject(new Error(SECRET))],
		["rejects with a string", () => Promise.reject(SECRET)],
		["rejects with what cannot be read", () => Promise.reject(unreadable())],
		["answers what cannot be read", () => unreadable()],
		["answers a string", async () => SECRET],
		["answers nothing", async () => undefined],
		["answers an empty object", async () => ({})],
		["answers a subject alone", async () => ({ subject: SECRET })],
		["answers HTML that is not text", async () => ({ ...CUSTOM, html: 7 })],
		["answers text that is not text", async () => ({ ...CUSTOM, text: [] })],
		["answers empty HTML", async () => ({ ...CUSTOM, html: " " })],
		["answers empty text", async () => ({ ...CUSTOM, text: "" })],
		["answers an empty subject", async () => ({ ...CUSTOM, subject: "\r\n" })],
		[
			"answers a subject that throws",
			async () => ({
				...CUSTOM,
				get subject(): string {
					throw new Error(SECRET);
				},
			}),
		],
	])("a mail that %s is Community's, with a warning", async (_n, mail) => {
		const ctx = await createTestCtx();
		plug(ctx, { mail });
		expect(await invitationOf(ctx)).toEqual(renderMail(BRAND, "es", BODY));
		expect(ctx.warnings).toHaveLength(1);
		// The module may throw what it was given: one-time links.
		expect(ctx.warnings.join().includes("secret-token")).toBe(false);
	});

	it("keeps the subject one header line", async () => {
		const ctx = await createTestCtx();
		const subject =
			"Hello\r\nBcc: thief@bad.test\nX: 1\u2028Y\u2029Z\u0085W\u0000V\tU \ud800";
		plug(ctx, { mail: async () => ({ ...CUSTOM, subject }) });
		expect((await invitationOf(ctx)).subject).toBe(
			"Hello Bcc: thief@bad.test X: 1 Y Z W V U \ufffd",
		);
	});

	it("hands the module a copy of the vars", async () => {
		const ctx = await createTestCtx();
		const vars = { inviteUrl: SECRET, workspaceName: "E", inviterName: "Ana" };
		plug(ctx, {
			mail: async (q: { vars: Record<string, string> }) => {
				q.vars.workspaceName = "other";
				return null;
			},
		});
		await renderBrandedMail(ctx, "invitation", BRAND, "es", BODY, {}, vars);
		expect(vars.workspaceName).toBe("E");
	});

	it("one that never answers is let go, and never holds the write queue", {
		timeout: BRAND_WAIT_MS + 5_000,
	}, async () => {
		const ctx = await createTestCtx();
		let asked = false;
		plug(ctx, {
			mail: () => {
				asked = true;
				return new Promise(() => {});
			},
		});
		const started = Date.now();
		const rendering = invitationOf(ctx);
		expect(asked).toBe(true);
		await runTx(ctx, async () => {});
		expect(Date.now() - started).toBeLessThan(BRAND_WAIT_MS);
		expect(await rendering).toEqual(renderMail(BRAND, "es", BODY));
		expect(Date.now() - started).toBeLessThan(BRAND_WAIT_MS + 2_000);
		expect(ctx.warnings).toHaveLength(1);
		expect(ctx.warnings.join().includes("secret-token")).toBe(false);
	});
});

describe("the six mails Ocicat writes", () => {
	const KEYS: Record<MailTemplateName, string[]> = {
		invitation: ["inviteUrl", "inviterName", "workspaceName"],
		notice: ["inboxUrl", "items", "more", "unsubscribeUrl"],
		digest: [
			"cyclesEnding",
			"day",
			"dueToday",
			"overdue",
			"unread",
			"unsubscribeUrl",
		],
		verify_email: ["personName", "verifyUrl"],
		password_reset: ["personName", "resetUrl"],
		test: [],
	};
	const LINKS: Record<MailTemplateName, [string, string] | null> = {
		invitation: ["inviteUrl", "/invite/"],
		notice: ["unsubscribeUrl", "/unsubscribe/"],
		digest: ["unsubscribeUrl", "/unsubscribe/"],
		verify_email: ["verifyUrl", "/verify-email/"],
		password_reset: ["resetUrl", "/reset/"],
		test: null,
	};

	it("are the list", () => {
		expect([...MAIL_TEMPLATES]).toEqual(Object.keys(KEYS));
	});

	it.each(Object.keys(KEYS) as MailTemplateName[])(
		"%s: the module's mail is the one that goes out",
		async (name) => {
			const w = await mailWorld("en");
			plug(w.ctx, {
				mail: async ({ template }: { template: string }) => ({
					subject: `Acme\r\nBcc: thief@bad.test (${template})`,
					html: `<p>${template}</p>`,
					text: template,
				}),
			});
			const m = await w.send[name]();
			expect(m.subject).toBe(`Acme Bcc: thief@bad.test (${name})`);
			// Compared, not printed: Community's would show its link.
			expect([m.html === `<p>${name}</p>`, m.text === name]).toEqual([
				true,
				true,
			]);
			// Ocicat's own headers stay whatever the template.
			expect(Object.keys(m.headers ?? {})).toEqual(
				name === "notice" || name === "digest"
					? ["List-Unsubscribe", "List-Unsubscribe-Post"]
					: [],
			);
		},
	);

	it.each(Object.keys(KEYS) as MailTemplateName[])(
		"%s: the footer, in the person's language",
		async (name) => {
			const w = await mailWorld("en");
			plug(w.ctx, { mailFooter: (l: string) => `<Acme ${l}>` });
			const m = await w.send[name]();
			expect(holds(m, "<Acme en>")).toEqual([false, true]);
			expect(m.html.includes("&lt;Acme en&gt;")).toBe(true);
			expect(holds(m, CREDIT.en)).toEqual([false, false]);
			plug(w.ctx, { mailFooter: () => null });
			expect(holds(await w.send[name](), CREDIT.en)).toEqual([false, false]);
			w.ctx.hooks.brand = null;
			expect(holds(await w.send[name](), CREDIT.en)).toEqual([true, true]);
		},
	);

	it.each(Object.keys(KEYS) as MailTemplateName[])(
		"%s: gets its documented vars, all text, and no secret but its own link",
		async (name) => {
			const w = await mailWorld("es");
			const seen: Array<{
				template: string;
				locale: string;
				vars: Record<string, string>;
			}> = [];
			plug(w.ctx, {
				mail: async (q: (typeof seen)[number]) => {
					seen.push(q);
					return CUSTOM;
				},
			});
			await w.send[name]();
			expect(seen.length).toBe(1);
			const { template, locale, vars } = expectDefined(seen[0], "the call");
			expect([template, locale]).toEqual([name, "es"]);
			expect(Object.keys(vars).sort()).toEqual(
				[...KEYS[name], "instanceName", "instanceUrl"].sort(),
			);
			expect(Object.values(vars).every((v) => typeof v === "string")).toBe(
				true,
			);
			expect(vars.instanceUrl).toBe("https://ocicat.test");
			const link = LINKS[name];
			const others = Object.entries(vars).filter(([k]) => k !== link?.[0]);
			if (link)
				expect(vars[link[0]]?.startsWith(`https://ocicat.test${link[1]}`)).toBe(
					true,
				);
			// Random tokens are 43 characters of base64url; nothing else carries one.
			expect(
				others.filter(([, v]) => /[\w-]{43}/.test(v)).map(([k]) => k),
			).toEqual([]);
			expect(
				others.filter(([, v]) => v.includes("test-hash:")).map(([k]) => k),
			).toEqual([]);
		},
	);

	it("lists travel as JSON, as plain text", async () => {
		const title = `<script>alert("x")</script>`;
		const w = await mailWorld("es", title);
		const seen: Record<string, Record<string, string>> = {};
		plug(w.ctx, {
			mail: async (q: { template: string; vars: Record<string, string> }) => {
				seen[q.template] = q.vars;
				return CUSTOM;
			},
		});
		await w.send.notice();
		await w.send.digest();
		const url = `https://ocicat.test/w/${w.ws.slug}/t/PUL-1`;
		expect(JSON.parse(seen.notice?.items ?? "")).toEqual([
			expect.objectContaining({ text: `PUL-1 · ${title}`, url }),
		]);
		expect(seen.notice?.more).toBe("0");
		expect(seen.digest?.day).toBe(MAIL_DAY);
		expect(JSON.parse(seen.digest?.dueToday ?? "")).toEqual([
			{ text: `PUL-1 · ${title}`, url },
		]);
		expect(JSON.parse(seen.digest?.overdue ?? "")).toEqual([]);
	});

	it.each(Object.keys(KEYS) as MailTemplateName[])(
		"%s: footer and template run outside every transaction",
		async (name) => {
			const w = await mailWorld();
			const inTx: string[] = [];
			const refused: string[] = [];
			plug(w.ctx, {
				mailFooter: () => {
					if (w.ctx.txScope?.current()) inTx.push("footer");
					return null;
				},
				mail: async () => {
					if (w.ctx.txScope?.current()) inTx.push("mail");
					// Refused at once inside a transaction (`txScope`).
					await runTx(w.ctx, async () => {}).catch(() => refused.push("mail"));
					return CUSTOM;
				},
			});
			expect((await w.send[name]()).subject).toBe(CUSTOM.subject);
			expect([inTx, refused]).toEqual([[], []]);
		},
	);

	it.each(Object.keys(KEYS) as MailTemplateName[])(
		"%s: a template that throws still sends Community's",
		async (name) => {
			const w = await mailWorld();
			let gotVars = false;
			plug(w.ctx, {
				mail: async (q: { vars: Record<string, string> }) => {
					gotVars = Object.keys(q.vars).length > 0;
					// A fixed text: should containment fail, nothing of the mail is printed.
					throw new Error(MARKER);
				},
			});
			const sent = await w.send[name]().then(
				(m) => holds(m, CREDIT.es),
				() => "rejected",
			);
			expect(sent).toEqual([true, true]);
			expect(gotVars).toBe(true);
			expect(w.ctx.warnings.length).toBe(1);
			expect(w.ctx.warnings.join().includes(MARKER)).toBe(false);
		},
	);
});
