import type { LiveEvent, PresenceScope } from "@cactusdeck/pulso-shared";
import { useQuery } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../api/queries";
import { Providers } from "../app/providers";
import { activateLocale } from "../i18n";
import { installFakeApi, installRealtime, server } from "../testing/server";
import { ConnectionNotice } from "./ConnectionNotice";
import { POLL_MS } from "./polling";
import {
	OFFLINE_NOTICE_MS,
	type RealtimeConfig,
	RealtimeProvider,
	useRealtime,
	useRealtimeEvents,
	useRealtimeStatus,
} from "./RealtimeProvider";
import { connectionState, isPolling, setConnectionState } from "./status";

const WS = "w1";
const base = { workspaceId: WS, actorId: "u1", at: 1 };

/** Time runs 100 times faster, so the waits of 1 s, 10 s and 30 s fit in a test. */
const fast: RealtimeConfig = {
	random: () => 1,
	setTimer: (fn, ms) => setTimeout(fn, ms / 100),
	clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
	batchMs: 5,
};

/** Time you move by hand, in real scale: `setTimer` queues, `advance` runs what is due. */
function virtualClock() {
	let now = 0;
	let seq = 0;
	const queue = new Map<number, { at: number; fn: () => void }>();
	return {
		setTimer(fn: () => void, ms: number) {
			const id = ++seq;
			queue.set(id, { at: now + ms, fn });
			return id;
		},
		clearTimer(h: unknown) {
			queue.delete(h as number);
		},
		advance(ms: number) {
			const end = now + ms;
			for (;;) {
				const due = [...queue.entries()]
					.filter(([, t]) => t.at <= end)
					.sort((a, b) => a[1].at - b[1].at)[0];
				if (!due) break;
				queue.delete(due[0]);
				now = due[1].at;
				due[1].fn();
			}
			now = end;
		},
	};
}
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));

const counts: Record<string, number> = {};
/** What `me` says about the workspace; the `bye access` tests change it. */
let meShowsWorkspace = true;
/** When set, `me` answers only once this resolves (the race of an answer that arrives after the unmount). */
let meGate: Promise<void> | null = null;
function Counted({
	name,
	queryKey,
}: {
	name: string;
	queryKey: readonly unknown[];
}) {
	useQuery({
		queryKey,
		queryFn: async () => {
			counts[name] = (counts[name] ?? 0) + 1;
			if (name === "me") {
				await meGate;
				return {
					user: { isInstanceAdmin: false },
					workspaces: meShowsWorkspace ? [{ workspace: { id: WS } }] : [],
				};
			}
			return counts[name];
		},
	});
	return null;
}
function Listener({ seen }: { seen: string[] }) {
	useRealtimeEvents((e) => seen.push(e.type));
	return null;
}
function Here({
	send,
}: {
	send: { current: ((scopes: PresenceScope[]) => void) | undefined };
}) {
	send.current = useRealtime().here;
	return null;
}
function Status() {
	return <p data-testid="status">{useRealtimeStatus()}</p>;
}

function mount(config: RealtimeConfig = fast, extra?: React.ReactNode) {
	return render(
		<Providers>
			<RealtimeProvider workspaceId={WS} config={config}>
				<Status />
				<ConnectionNotice />
				<Counted name="members" queryKey={queryKeys.members(WS)} />
				<Counted name="me" queryKey={queryKeys.me} />
				{extra}
			</RealtimeProvider>
		</Providers>,
	);
}
beforeAll(() => activateLocale("es"));
const status = () => screen.getByTestId("status").textContent;
/**
 * `members` is loaded and the server is watching. A query loaded before the `watch` was sent is asked
 * again once (the catch-up); counting starts after that, so the tests count what an event or a drop adds.
 */
async function loaded(rt: ReturnType<typeof installRealtime>) {
	await waitFor(() => expect(counts.members).toBeGreaterThanOrEqual(1));
	await waitFor(() => expect(status()).toBe("live"));
	await waitFor(() =>
		expect(rt.received.some((m) => m.kind === "watch")).toBe(true),
	);
	await tick(80);
	counts.members = 1;
}

afterEach(() => {
	meShowsWorkspace = true;
	meGate = null;
	for (const k of Object.keys(counts)) delete counts[k];
	setConnectionState("idle");
	vi.useRealTimers();
});

describe("RealtimeProvider", () => {
	it("opens one connection, watches the workspace and goes live on hello", async () => {
		const rt = installRealtime();
		mount();
		expect(status()).toBe("connecting");
		await waitFor(() => expect(status()).toBe("live"));
		expect(rt.connections).toBe(1);
		await waitFor(() =>
			expect(rt.received).toEqual([{ kind: "watch", workspaceId: WS }]),
		);
		expect(connectionState()).toBe("live");
	});

	it("an event refreshes what is on screen, once for a burst, own events included", async () => {
		const rt = installRealtime();
		mount();
		await loaded(rt);
		const own: LiveEvent = { type: "members", ...base };
		act(() => {
			for (let i = 0; i < 5; i++) rt.event(own);
		});
		await waitFor(() => expect(counts.members).toBe(2));
		await new Promise((r) => setTimeout(r, 60));
		expect(counts.members).toBe(2);
	});

	it("ignores an event of another workspace", async () => {
		const rt = installRealtime();
		mount();
		await loaded(rt);
		act(() => rt.event({ type: "members", ...base, workspaceId: "other" }));
		await new Promise((r) => setTimeout(r, 60));
		expect(counts.members).toBe(1);
	});

	it("hands every event, presence and notification too, to the listeners", async () => {
		const rt = installRealtime();
		const seen: string[] = [];
		mount(fast, <Listener seen={seen} />);
		await waitFor(() => expect(status()).toBe("live"));
		act(() => {
			rt.event({ type: "presence", scope: { projectId: "p1" }, people: [] });
			rt.event({ type: "notification", workspaceId: WS, unread: 1 });
		});
		await waitFor(() => expect(seen).toEqual(["presence", "notification"]));
	});

	it("sends `here`, and again after reconnecting", async () => {
		const rt = installRealtime();
		const send = {
			current: undefined as ((s: PresenceScope[]) => void) | undefined,
		};
		mount(fast, <Here send={send} />);
		await waitFor(() => expect(status()).toBe("live"));
		act(() => send.current?.([{ projectId: "p1" }]));
		await waitFor(() =>
			expect(rt.received).toContainEqual({
				kind: "here",
				scopes: [{ projectId: "p1" }],
			}),
		);
		act(() => rt.drop());
		await waitFor(() => expect(rt.connections).toBe(2));
		await waitFor(() =>
			expect(rt.received.filter((m) => m.kind === "here")).toHaveLength(2),
		);
	});

	it("after a drop it goes offline, comes back, and refreshes everything on screen", async () => {
		const rt = installRealtime();
		mount();
		await loaded(rt);
		act(() => rt.drop());
		await waitFor(() => expect(status()).not.toBe("live"));
		await waitFor(() => expect(status()).toBe("live"));
		expect(rt.connections).toBe(2);
		await waitFor(() => expect(counts.members).toBe(2));
		expect(rt.received.filter((m) => m.kind === "watch")).toHaveLength(2);
	});

	it("`bye access` does not loop: it asks `me` again, waits, and tries once more", async () => {
		const rt = installRealtime();
		mount();
		await waitFor(() => expect(status()).toBe("live"));
		await waitFor(() => expect(counts.me).toBe(1));
		act(() => rt.bye("access"));
		await waitFor(() => expect(counts.me).toBe(2));
		await new Promise((r) => setTimeout(r, 150));
		expect(rt.connections).toBe(1);
		await waitFor(() => expect(rt.connections).toBe(2));
		await waitFor(() => expect(status()).toBe("live"));
	});

	it("`bye access` with no access left in `me` stays offline: no loop, the notice, and Retry tries again", async () => {
		const rt = installRealtime();
		const clock = virtualClock();
		const user = userEvent.setup();
		mount({ ...fast, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
		await waitFor(() => expect(status()).toBe("live"));
		await waitFor(() => expect(counts.me).toBe(1));
		meShowsWorkspace = false;
		act(() => rt.bye("access"));
		await waitFor(() => expect(counts.me).toBe(2));
		await tick();
		for (let i = 0; i < 5; i++) {
			act(() => clock.advance(30_000));
			await tick();
		}
		expect(rt.connections).toBe(1);
		expect(status()).toBe("offline");
		expect(screen.getByRole("status")).toHaveTextContent(
			"Sin conexión en vivo",
		);
		meShowsWorkspace = true;
		await user.click(screen.getByRole("button", { name: "Reintentar" }));
		await waitFor(() => expect(status()).toBe("live"));
		expect(rt.connections).toBe(2);
	});

	it("nothing reconnects after the provider is gone, even if `me` answers late", async () => {
		const rt = installRealtime();
		const clock = virtualClock();
		const view = mount({
			...fast,
			setTimer: clock.setTimer,
			clearTimer: clock.clearTimer,
		});
		await waitFor(() => expect(status()).toBe("live"));
		await waitFor(() => expect(counts.me).toBe(1));
		let release: () => void = () => {};
		meGate = new Promise<void>((r) => {
			release = r;
		});
		act(() => rt.bye("access"));
		// The provider is gone while `me` is still being asked: its answer must find nobody to reconnect.
		await waitFor(() => expect(counts.me).toBe(2));
		view.unmount();
		release();
		await tick(50);
		act(() => clock.advance(120_000));
		await tick(50);
		expect(rt.connections).toBe(1);
		expect(rt.open).toBe(0);
	});
});

describe("the offline notice without a workspace", () => {
	it("never appears: there is nothing to connect to, so nothing to report", async () => {
		const clock = virtualClock();
		render(
			<Providers>
				<RealtimeProvider
					workspaceId={undefined}
					config={{
						...fast,
						setTimer: clock.setTimer,
						clearTimer: clock.clearTimer,
					}}
				>
					<ConnectionNotice />
				</RealtimeProvider>
			</Providers>,
		);
		const region = screen.getByRole("status");
		act(() => clock.advance(15_000));
		await tick();
		expect(region).toBeEmptyDOMElement();
		expect(screen.queryByRole("button")).toBeNull();
	});
});

describe("too many tabs", () => {
	it("the refused tab stays down with its own notice and does not retry; it tries again when it is seen", async () => {
		const rt = installRealtime();
		rt.limit();
		const clock = virtualClock();
		mount({ ...fast, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
		const region = screen.getByRole("status");
		await waitFor(() =>
			expect(region).toHaveTextContent("Demasiadas pestañas abiertas"),
		);
		await waitFor(() => expect(status()).toBe("offline"));
		for (let i = 0; i < 6; i++) {
			act(() => clock.advance(30_000));
			await tick();
		}
		expect(rt.connections).toBe(1);
		// Another tab was closed; this one comes into view.
		rt.limit(false);
		act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await waitFor(() => expect(status()).toBe("live"));
		expect(rt.connections).toBe(2);
		await waitFor(() => expect(region).toBeEmptyDOMElement());
	});

	it("a tab that is hidden does not try again", async () => {
		const rt = installRealtime();
		rt.limit();
		mount();
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent(
				"Demasiadas pestañas abiertas",
			),
		);
		const hidden = vi
			.spyOn(document, "visibilityState", "get")
			.mockReturnValue("hidden");
		try {
			rt.limit(false);
			act(() => {
				document.dispatchEvent(new Event("visibilitychange"));
			});
			await tick(100);
			expect(rt.connections).toBe(1);
		} finally {
			hidden.mockRestore();
		}
	});
});

describe("catching up once the server watches", () => {
	it("refetches what was loaded before the watch was sent, but not `me`", async () => {
		const rt = installRealtime();
		mount();
		await waitFor(() => expect(counts.members).toBe(1));
		await waitFor(() => expect(status()).toBe("live"));
		await waitFor(() =>
			expect(rt.received.some((m) => m.kind === "watch")).toBe(true),
		);
		await waitFor(() => expect(counts.members).toBe(2));
		await tick(60);
		expect(counts.me).toBe(1);
	});
});

describe("the offline notice", () => {
	it("keeps its live region mounted and fills it 10 s after the connection is lost, whatever the retries do", async () => {
		const rt = installRealtime();
		rt.refuse();
		const clock = virtualClock();
		mount({ ...fast, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
		// The region exists, empty, before there is anything to say.
		const region = screen.getByRole("status");
		expect(region).toBeEmptyDOMElement();
		// Retries wait 1 s, 2 s, 4 s: the status flips offline/connecting several times before 10 s.
		for (let i = 0; i < 9; i++) {
			act(() => clock.advance(1000));
			await tick();
		}
		expect(rt.connections).toBeGreaterThan(2);
		expect(region).toBeEmptyDOMElement();
		act(() => clock.advance(1000));
		await tick();
		expect(screen.getByRole("status")).toBe(region);
		expect(region).toHaveTextContent("Sin conexión en vivo");
		expect(OFFLINE_NOTICE_MS).toBe(10_000);
	});

	it("Retry reconnects and the text goes, the region stays", async () => {
		const rt = installRealtime();
		rt.refuse();
		const user = userEvent.setup();
		mount();
		const region = screen.getByRole("status");
		await waitFor(
			() => expect(region).toHaveTextContent("Sin conexión en vivo"),
			{
				timeout: 2000,
			},
		);
		rt.refuse(false);
		await user.click(screen.getByRole("button", { name: "Reintentar" }));
		await waitFor(() => expect(status()).toBe("live"));
		await waitFor(() => expect(region).toBeEmptyDOMElement());
		expect(screen.getByRole("status")).toBe(region);
	});
});

describe("polling while the connection is down", () => {
	it("is on for `connecting` and `offline`, off for `live` and when no connection is wanted", () => {
		for (const [state, expected] of [
			["idle", false],
			["live", false],
			["connecting", true],
			["offline", true],
		] as const) {
			setConnectionState(state);
			expect(isPolling()).toBe(expected);
		}
		expect(POLL_MS).toBe(30_000);
	});

	it("queries on screen ask again every 30 s only while the connection is down, never `me`", async () => {
		const rt = installRealtime();
		installFakeApi();
		const ticks = new Set<() => void>();
		// Waits that never end: once down, it stays down. The 30 s tick is fired by hand.
		mount({
			...fast,
			setTimer: () => 0,
			clearTimer: () => {},
			setInterval: (fn) => {
				ticks.add(fn);
				return fn;
			},
			clearInterval: (h) => {
				ticks.delete(h as () => void);
			},
		});
		await loaded(rt);
		await waitFor(() => expect(counts.me).toBe(1));
		act(() => {
			for (const t of ticks) t();
		});
		await new Promise((r) => setTimeout(r, 50));
		expect(counts.members).toBe(1);
		act(() => rt.drop());
		await waitFor(() => expect(status()).toBe("offline"));
		await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
		act(() => {
			for (const t of ticks) t();
		});
		await waitFor(() => expect(counts.members).toBe(2));
		expect(counts.me).toBe(1);
	});

	it("does not refetch while the server does not answer (the screens would show an error)", async () => {
		const rt = installRealtime();
		server.use(http.get("/api/v1/instance", () => HttpResponse.error()));
		const ticks = new Set<() => void>();
		mount({
			...fast,
			setTimer: () => 0,
			clearTimer: () => {},
			setInterval: (fn) => {
				ticks.add(fn);
				return fn;
			},
			clearInterval: (h) => {
				ticks.delete(h as () => void);
			},
		});
		await loaded(rt);
		act(() => rt.drop());
		await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
		act(() => {
			for (const t of ticks) t();
		});
		await new Promise((r) => setTimeout(r, 100));
		expect(counts.members).toBe(1);
	});
});
