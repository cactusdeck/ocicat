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

describe("what a tab remembers of who is here", () => {
	beforeEach(() => vi.useFakeTimers());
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

describe("how often a tab says where it is", () => {
	beforeEach(() => {
		vi.useFakeTimers();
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
