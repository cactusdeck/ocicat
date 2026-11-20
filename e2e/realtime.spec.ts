import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import {
	ADMIN,
	type Api,
	dictionary,
	ensurePerson,
	expect,
	expectNoSeriousViolations,
	freePort,
	GUEST,
	MEMBER,
	openApi,
	openSession,
	ownDatabaseUrl,
	ownServer,
	PASSWORD,
	type SeededProject,
	seedProject,
	signInAsAdmin,
	test,
} from "./support";

// Live updates, presence and the inbox, seen from two browsers: Ada (admin, the one who
// works), Beto (member, who watches) and Gus (guest, who must see nothing of the restricted
// project RT). Ada's changes go through the API: the screen under test is the receiver's.
test.describe.configure({ mode: "serial" });

let slug = "";
let betoId = "";
let rt: SeededProject;
let visible: SeededProject;
const taskIds: Record<string, string> = {};

function setup(testInfo: { project: { metadata: unknown } }) {
	const locale = (testInfo.project.metadata as { locale: "es" | "en" }).locale;
	return { locale, t: dictionary(locale) };
}

async function taskId(api: Api, workspace: string, ref: string) {
	const found = taskIds[ref];
	if (found) return found;
	const task = await api.get<{ id: string }>(
		`/workspaces/${workspace}/tasks/${ref}`,
	);
	taskIds[ref] = task.id;
	return task.id;
}

function column(page: Page, index: number) {
	return page.locator("section[id^=column-]").nth(index);
}

/** The number the inbox link announces, 0 when it announces none. */
async function unreadOf(page: Page): Promise<number> {
	const text = await page
		.locator('nav a[href$="/inbox"]')
		.first()
		.textContent();
	return Number(text?.match(/\d+/)?.[0] ?? 0);
}

/**
 * Records the frames a page receives (call before `goto`, or `hello` is lost). `live(from)`
 * resolves when a presence frame arrived after index `from`: the server only sends it once it
 * processed `watch` and `here`, so from then on this page receives workspace events.
 */
function trackFrames(page: Page) {
	const frames: string[] = [];
	page.on("websocket", (socket) => {
		socket.on("framereceived", (frame) => frames.push(String(frame.payload)));
	});
	return {
		frames,
		live: (from = 0) =>
			expect
				.poll(() =>
					frames.slice(from).some((f) => f.includes('"type":"presence"')),
				)
				.toBe(true),
	};
}

test.beforeAll(async ({ playwright }, testInfo) => {
	const { locale } = setup(testInfo);
	const baseURL = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, baseURL);
	try {
		const workspace = await signInAsAdmin(admin, locale);
		slug = workspace.slug;
		betoId = await ensurePerson(
			admin,
			playwright,
			slug,
			MEMBER,
			"member",
			locale,
		);
		const gusId = await ensurePerson(
			admin,
			playwright,
			slug,
			GUEST,
			"guest",
			locale,
		);
		// RT: the guest is not a member of it. GV: the one the guest can see.
		rt = await seedProject(admin, slug, { name: "Realtime", key: "RT" }, [
			{ title: "Preparar el lanzamiento" },
			{ title: "Revisar la copia secreta" },
			{ title: "Cerrar el trimestre" },
		]);
		visible = await seedProject(
			admin,
			slug,
			{ name: "Visible", key: "GV", memberIds: [gusId] },
			[{ title: "Tarea visible" }],
		);
	} finally {
		await admin.dispose();
	}
});

test("a. a card Ada moves shows in its new column for Beto, with no reload, in under 2 s", async ({
	browser,
	playwright,
}, testInfo) => {
	const ref = rt.refs[1] ?? "";
	const ada = await openApi(playwright, String(testInfo.project.use.baseURL));
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const tracked = trackFrames(beto.page);
	try {
		await ada.post("/auth/login", {
			email: ADMIN.email,
			password: PASSWORD,
		});
		await beto.page.goto(`/w/${slug}/p/RT/board`);
		await expect(column(beto.page, 0)).toContainText(ref);
		await tracked.live();
		await ada.post(`/tasks/${await taskId(ada, slug, ref)}/move`, {
			statusId: rt.statusIds[1],
		});
		await expect(column(beto.page, 1)).toContainText(ref, { timeout: 2000 });
		await expect(column(beto.page, 0)).not.toContainText(ref);
	} finally {
		await beto.context.close();
		await ada.dispose();
	}
});

test("b. a mention raises Beto's inbox number, he opens the notice, reads the comment and the number drops", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const ref = rt.refs[0] ?? "";
	const named = (count: number) =>
		count === 0
			? t("shell.nav.inbox")
			: `${t("shell.nav.inbox")} ${count} ${t("inbox.unreadSuffix")}`;
	const comment = "¿Puedes confirmar la fecha del lanzamiento?";
	const ada = await openApi(playwright, String(testInfo.project.use.baseURL));
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const tracked = trackFrames(beto.page);
	try {
		await ada.post("/auth/login", {
			email: ADMIN.email,
			password: PASSWORD,
		});
		await beto.page.goto(`/w/${slug}/p/RT/board`);
		await expect(column(beto.page, 0)).toContainText(ref);
		await tracked.live();
		const before = await unreadOf(beto.page);
		await ada.post(`/tasks/${await taskId(ada, slug, ref)}/comments`, {
			body: `<@${betoId}> ${comment}`,
		});
		const link = beto.page.locator('nav a[href$="/inbox"]').first();
		await expect(link).toHaveAccessibleName(named(before + 1));
		await link.click();
		const list = beto.page.getByRole("list", { name: t("inbox.list") });
		const row = list
			.getByRole("listitem")
			.filter({ hasText: `${ADMIN.name} ${t("inbox.verb.mention")}` })
			.filter({ hasText: ref });
		await expect(row.first()).toBeVisible();
		await expectNoSeriousViolations(beto.page);
		// A notice that arrives while the inbox is open is announced, and the focus stays.
		await beto.page.evaluate(() => {
			(window as unknown as { held: Element | null }).held =
				document.activeElement;
		});
		const other = rt.refs[2] ?? "";
		await ada.post(`/tasks/${await taskId(ada, slug, other)}/comments`, {
			body: `<@${betoId}> segundo aviso`,
		});
		await expect(beto.page.locator("#pulso-live")).toContainText(
			`${ADMIN.name} ${t("inbox.verb.mention")} ${other}`,
		);
		expect(
			await beto.page.evaluate(
				() =>
					document.activeElement ===
					(window as unknown as { held: Element | null }).held,
			),
		).toBe(true);
		await row.first().locator("a[data-task-link]").click();
		await expect(beto.page).toHaveURL(new RegExp(`peek=${ref}`));
		const panel = beto.page.locator("[role=dialog][data-shortcut-scope=task]");
		await expect(panel).toContainText(comment);
		await expectNoSeriousViolations(beto.page);
		// Opened = read: one of the two new notices is gone from the number (the page behind
		// the panel is hidden from the accessibility tree, so read the number from its text).
		await expect.poll(() => unreadOf(beto.page)).toBe(before + 1);
	} finally {
		await beto.context.close();
		await ada.dispose();
	}
});

test("c. two people on the same task each see the other's avatar", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const label = (name: string) =>
		new RegExp(
			`^${t("presence.label", { names: "" }).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*${name}`,
		);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	try {
		const ref = rt.refs[0] ?? "";
		await ada.page.goto(`/w/${slug}/t/${ref}`);
		await beto.page.goto(`/w/${slug}/t/${ref}`);
		await expect(
			ada.page.getByRole("button", { name: label(MEMBER.name) }).first(),
		).toBeVisible();
		await expect(
			beto.page.getByRole("button", { name: label(ADMIN.name) }).first(),
		).toBeVisible();
		await expectNoSeriousViolations(ada.page);
		// Nobody sees themselves.
		await expect(
			ada.page.getByRole("button", { name: label(ADMIN.name) }),
		).toHaveCount(0);
		await expect(
			beto.page.getByRole("button", { name: label(MEMBER.name) }),
		).toHaveCount(0);
		// When Beto leaves, his avatar goes.
		await beto.page.goto(`/w/${slug}`);
		await expect(
			ada.page.getByRole("button", { name: label(MEMBER.name) }),
		).toHaveCount(0);
	} finally {
		await ada.context.close();
		await beto.context.close();
	}
});

test("d. a guest without access to RT receives no frame that mentions it", async ({
	browser,
	playwright,
}, testInfo) => {
	const ada = await openApi(playwright, String(testInfo.project.use.baseURL));
	const gus = await openSession(browser, testInfo, playwright, GUEST.email);
	const frames: string[] = [];
	// Before `goto`, or the first frames (`hello`) are lost.
	gus.page.on("websocket", (socket) => {
		socket.on("framereceived", (frame) => frames.push(String(frame.payload)));
	});
	try {
		await ada.post("/auth/login", {
			email: ADMIN.email,
			password: PASSWORD,
		});
		await gus.page.goto(`/w/${slug}`);
		await expect
			.poll(() => frames.some((f) => f.includes('"hello"')))
			.toBe(true);
		// The watch is in effect once a change in the guest's own project reaches the page.
		await ada.post("/tasks", {
			projectId: visible.id,
			title: "Primer marcador",
			statusId: visible.statusIds[0],
		});
		await expect
			.poll(() => frames.some((f) => f.includes(visible.id)))
			.toBe(true);
		const marked = frames.length;

		// Everything Ada does in RT...
		const title = "Tarea secreta de RT";
		const created = await ada.post<{ id: string; ref: string }>("/tasks", {
			projectId: rt.id,
			title,
			statusId: rt.statusIds[0],
		});
		await ada.patch(`/tasks/${created.id}`, { title: `${title} v2` });
		await ada.post(`/tasks/${created.id}/move`, { statusId: rt.statusIds[2] });
		await ada.post(`/tasks/${created.id}/comments`, {
			body: `<@${betoId}> el plan secreto`,
		});
		await ada.post(`/tasks/${await taskId(ada, slug, rt.refs[2] ?? "")}/move`, {
			statusId: rt.statusIds[1],
		});
		await ada.patch(`/projects/${rt.id}`, { description: "reservado" });
		// ...then one change the guest may see. Frames arrive in order, so once it shows up
		// everything before it has been delivered or never will be.
		const marker = await ada.post<{ id: string }>("/tasks", {
			projectId: visible.id,
			title: "Marcador visible",
			statusId: visible.statusIds[0],
		});
		await expect
			.poll(() => frames.slice(marked).some((f) => f.includes(visible.id)), {
				timeout: 5000,
			})
			.toBe(true);
		expect(marker.id).toBeTruthy();

		expect(frames.length).toBeGreaterThan(1);
		const forbidden = [
			rt.id,
			created.id,
			created.ref,
			title,
			...rt.refs,
			"Realtime",
			"secreto",
			...Object.values(taskIds),
		];
		for (const frame of frames) {
			for (const needle of forbidden) expect(frame).not.toContain(needle);
			expect(frame).not.toMatch(/\bRT-\d+/);
			expect(frame).not.toContain('"RT"');
		}
		// And the guest's own screen does not know the project.
		await expect(gus.page.getByText("Realtime")).toHaveCount(0);
	} finally {
		await gus.context.close();
		await ada.dispose();
	}
});

test("e. when the server restarts the notice appears and goes by itself, and a later change still reaches Beto", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(150_000);
	const { locale, t } = setup(testInfo);
	const dataDir = mkdtempSync(join(tmpdir(), "pulso-e2e-restart-"));
	let server: ReturnType<typeof ownServer> | undefined;
	let adaApi: Api | undefined;
	let beto: Awaited<ReturnType<typeof openSession>> | undefined;
	try {
		server = ownServer(
			await freePort(),
			dataDir,
			ownDatabaseUrl(testInfo.project.metadata),
		);
		await server.start();
		adaApi = await openApi(playwright, server.origin);
		const workspace = await signInAsAdmin(adaApi, locale);
		await ensurePerson(
			adaApi,
			playwright,
			workspace.slug,
			MEMBER,
			"member",
			locale,
		);
		const project = await seedProject(
			adaApi,
			workspace.slug,
			{ name: "Restart", key: "RS" },
			[{ title: "Antes del reinicio" }, { title: "Después del reinicio" }],
		);
		const ref = project.refs[1] ?? "";
		beto = await openSession(
			browser,
			testInfo,
			playwright,
			MEMBER.email,
			server.origin,
		);
		const tracked = trackFrames(beto.page);
		await beto.page.goto(`${server.origin}/w/${workspace.slug}/p/RS/board`);
		await tracked.live();
		await expect(column(beto.page, 0)).toContainText(ref);
		const notice = beto.page.getByText(t("realtime.offline"));
		await expect(notice).toHaveCount(0);

		await server.stop();
		// The notice waits ~10 s so a blink does not flash it.
		await expect(notice).toBeVisible({ timeout: 30_000 });
		await expectNoSeriousViolations(beto.page);

		const afterRestart = tracked.frames.length;
		await server.start();
		await expect(notice).toHaveCount(0, { timeout: 60_000 });

		// Same data: Ada's session is still good.
		const id = await adaApi.get<{ id: string }>(
			`/workspaces/${workspace.slug}/tasks/${ref}`,
		);
		await tracked.live(afterRestart);
		await adaApi.post(`/tasks/${id.id}/move`, {
			statusId: project.statusIds[1],
		});
		await expect(column(beto.page, 1)).toContainText(ref, { timeout: 5000 });
		await expectNoSeriousViolations(beto.page);
	} finally {
		await beto?.context.close();
		await adaApi?.dispose();
		await server?.stop();
		rmSync(dataDir, { recursive: true, force: true });
	}
});

test("f. an accent Ada gives the space repaints Beto's open page with no reload, and putting it back does too", async ({
	browser,
	playwright,
}, testInfo) => {
	const ada = await openApi(playwright, String(testInfo.project.use.baseURL));
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const tracked = trackFrames(beto.page);
	const accent = () =>
		beto.page.evaluate(() =>
			getComputedStyle(document.documentElement)
				.getPropertyValue("--accent")
				.trim(),
		);
	try {
		await ada.post("/auth/login", {
			email: ADMIN.email,
			password: PASSWORD,
		});
		await beto.page.goto(`/w/${slug}/p/RT/board`);
		await expect(column(beto.page, 0)).toContainText(rt.refs[0] ?? "");
		await tracked.live();
		await expect(beto.page.locator("link[rel=icon]")).toHaveAttribute(
			"href",
			// The server stamps the icon with the brand version (`?v=`), so a changed logo is never stale.
			/^\/brand\/favicon(\?v=\d+)?$/,
		);
		const before = await accent();
		expect(before).toMatch(/^#[0-9a-f]{6}$/);

		await ada.patch(`/workspaces/${slug}/appearance`, { accent: "#7c3aed" });
		await expect.poll(accent, { timeout: 5000 }).not.toBe(before);
		await expect(beto.page.locator("#pulso-workspace-theme")).toHaveCount(1);
		await expect(
			beto.page.locator('link[rel=stylesheet][href^="/theme.css?v="]'),
		).toHaveCount(1);
		await expectNoSeriousViolations(beto.page);

		// Back to the installation's own: the space stops overriding, with no reload either.
		await ada.patch(`/workspaces/${slug}/appearance`, { accent: null });
		await expect.poll(accent, { timeout: 5000 }).toBe(before);
	} finally {
		await ada.patch(`/workspaces/${slug}/appearance`, { accent: null });
		await beto.context.close();
		await ada.dispose();
	}
});
