import type { LiveEvent, PresenceScope } from "@cactusdeck/pulso-shared";
import { useQuery } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../api/queries";
import { createQueryClient, POLL_MS, Providers } from "../app/providers";
import { activateLocale } from "../i18n";
import { installRealtime } from "../testing/server";
import { ConnectionNotice } from "./ConnectionNotice";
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

const counts: Record<string, number> = {};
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

afterEach(() => {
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
		await waitFor(() => expect(counts.members).toBe(1));
		await waitFor(() => expect(status()).toBe("live"));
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
		await waitFor(() => expect(status()).toBe("live"));
		await waitFor(() => expect(counts.members).toBe(1));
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
		await waitFor(() => expect(status()).toBe("live"));
		await waitFor(() => expect(counts.members).toBe(1));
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

	it("tells after 10 s without a connection, and Retry reconnects", async () => {
		const rt = installRealtime();
		rt.refuse();
		const user = userEvent.setup();
		mount();
		expect(screen.queryByRole("status", { name: "" })).toBeNull();
		await waitFor(() => expect(status()).not.toBe("live"));
		const notice = await screen.findByText(
			"Sin conexión en vivo",
			{},
			{ timeout: 2000 },
		);
		expect(notice).toBeInTheDocument();
		rt.refuse(false);
		await user.click(screen.getByRole("button", { name: "Reintentar" }));
		await waitFor(() => expect(status()).toBe("live"));
		await waitFor(() =>
			expect(screen.queryByText("Sin conexión en vivo")).toBeNull(),
		);
		expect(OFFLINE_NOTICE_MS).toBe(10_000);
	});
});

describe("polling while the connection is down", () => {
	it("is on for `connecting` and `offline`, off for `live` and when no connection is wanted", () => {
		const poll = () => {
			const interval = createQueryClient().getDefaultOptions().queries
				?.refetchInterval as (() => unknown) | undefined;
			return interval?.();
		};
		for (const [state, expected] of [
			["idle", false],
			["live", false],
			["connecting", POLL_MS],
			["offline", POLL_MS],
		] as const) {
			setConnectionState(state);
			expect(poll()).toBe(expected);
			expect(isPolling()).toBe(expected !== false);
		}
		expect(POLL_MS).toBe(30_000);
	});

	it("queries on screen ask again every 30 s only while the connection is down", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const rt = installRealtime();
		// Waits that never end: once down, it stays down.
		mount({ ...fast, setTimer: () => 0, clearTimer: () => {} });
		await waitFor(() => expect(status()).toBe("live"));
		await waitFor(() => expect(counts.members).toBe(1));
		await act(async () => {
			vi.advanceTimersByTime(POLL_MS * 3);
		});
		expect(counts.members).toBe(1);
		act(() => rt.drop());
		await waitFor(() => expect(status()).toBe("offline"));
		await act(async () => {
			vi.advanceTimersByTime(POLL_MS);
		});
		await waitFor(() => expect(counts.members).toBe(2));
	});
});
