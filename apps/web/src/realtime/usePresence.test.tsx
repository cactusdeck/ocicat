import type { LiveEvent, PresenceScope } from "@cactusdeck/pulso-shared";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const here = vi.fn<(scopes: PresenceScope[]) => void>();
let listener: (event: LiveEvent) => void = () => {};
vi.mock("./RealtimeProvider", () => ({
	useRealtime: () => ({ here, status: "live" }),
	useRealtimeEvents: (l: (event: LiveEvent) => void) => {
		listener = l;
	},
}));

import { useAnnounceHere, useOthersHere } from "./usePresence";

function Seen({ id }: { id: string }) {
	return <p>{useOthersHere({ projectId: id }, "me").join(",") || "nobody"}</p>;
}

function Where({ id }: { id: string }) {
	useAnnounceHere([{ projectId: id }]);
	return null;
}

// The tab's send times live in the module: every test starts well after the last one ended.
let clock = Date.now();
const later = () => {
	vi.useFakeTimers();
	clock += 1_000_000;
	vi.setSystemTime(clock);
};

describe("what a tab remembers of who is here", () => {
	beforeEach(later);
	afterEach(() => vi.useRealTimers());

	it("keeps the list when the screen that claims the place goes and comes back within the debounce", async () => {
		const first = render(<Where id="k1" />);
		const seen = render(<Seen id="k1" />);
		act(() =>
			listener({
				type: "presence",
				scope: { projectId: "k1" },
				people: [{ userId: "u2", since: 1 }],
			}),
		);
		expect(screen.getByText("u2")).toBeInTheDocument();
		// Unmount, then mount again: no message goes out for it, so no new snapshot comes.
		first.unmount();
		const second = render(<Where id="k1" />);
		seen.rerender(<Seen id="k1" />);
		expect(screen.getByText("u2")).toBeInTheDocument();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000);
		});
		seen.rerender(<Seen id="k1" />);
		expect(screen.getByText("u2")).toBeInTheDocument();
		second.unmount();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000);
		});
	});
});

describe("hiding and showing the tab quickly", () => {
	beforeEach(() => {
		later();
		here.mockClear();
	});
	afterEach(() => vi.useRealTimers());

	it("keeps the list when the tab comes back before the hidden message could go out", async () => {
		const state = (v: "hidden" | "visible") => {
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => v,
			});
			document.dispatchEvent(new Event("visibilitychange"));
		};
		const where = render(<Where id="h1" />);
		const seen = render(<Seen id="h1" />);
		act(() =>
			listener({
				type: "presence",
				scope: { projectId: "h1" },
				people: [{ userId: "u2", since: 1 }],
			}),
		);
		try {
			await act(async () => {
				await vi.advanceTimersByTimeAsync(400);
			});
			expect(here).toHaveBeenCalledTimes(1);
			// Hidden right after a send: the message has to wait for the interval; shown again first.
			await act(async () => {
				state("hidden");
				await vi.advanceTimersByTimeAsync(100);
				state("visible");
				await vi.advanceTimersByTimeAsync(2000);
			});
			seen.rerender(<Seen id="h1" />);
			expect(screen.getByText("u2")).toBeInTheDocument();
			expect(here).toHaveBeenCalledTimes(1);
		} finally {
			state("visible");
			where.unmount();
			await act(async () => {
				await vi.advanceTimersByTimeAsync(2000);
			});
		}
	});
});

describe("how often a tab says where it is", () => {
	beforeEach(() => {
		later();
		here.mockClear();
	});
	afterEach(() => vi.useRealTimers());

	it("never sends more than about one message a second, whatever the changes", async () => {
		const view = render(<Where id="a0" />);
		for (let i = 1; i <= 28; i++) {
			await act(async () => {
				await vi.advanceTimersByTimeAsync(350);
			});
			view.rerender(<Where id={`a${i}`} />);
		}
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000);
		});
		// 28 changes in ~10 s: the server's limit is 20 per 10 s (and pongs count too).
		expect(here.mock.calls.length).toBeLessThanOrEqual(11);
		// The last state always gets out.
		expect(here.mock.calls.at(-1)?.[0]).toEqual([{ projectId: "a28" }]);
		view.unmount();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000);
		});
	});
});
