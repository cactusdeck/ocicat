import { act, render, renderHook, screen } from "@testing-library/react";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { activateLocale } from "../i18n";
import { LoadingArea } from "./LoadingArea";
import { useDelayedLoader } from "./useDelayedLoader";

beforeAll(() => activateLocale("es"));
beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

function advance(ms: number) {
	act(() => {
		vi.advanceTimersByTime(ms);
	});
}

function setup(loading: boolean) {
	return renderHook(({ loading }) => useDelayedLoader(loading), {
		initialProps: { loading },
	});
}

describe("useDelayedLoader", () => {
	it("shows nothing when loading ends before 300 ms", () => {
		const { result, rerender } = setup(true);
		advance(299);
		expect(result.current).toEqual({ blocking: true, visible: false });
		rerender({ loading: false });
		expect(result.current).toEqual({ blocking: false, visible: false });
		advance(2000);
		expect(result.current).toEqual({ blocking: false, visible: false });
	});

	it("appears at 300 ms", () => {
		const { result } = setup(true);
		advance(300);
		expect(result.current).toEqual({ blocking: true, visible: true });
	});

	it("once visible, holds until 900 ms after it appeared even if loading ended", () => {
		const { result, rerender } = setup(true);
		advance(300);
		expect(result.current.visible).toBe(true);
		advance(100);
		rerender({ loading: false });
		expect(result.current).toEqual({ blocking: true, visible: true });
		advance(799);
		expect(result.current).toEqual({ blocking: true, visible: true });
		advance(1);
		expect(result.current).toEqual({ blocking: false, visible: false });
	});

	it("loading again during the hold keeps it visible without a new delay", () => {
		const { result, rerender } = setup(true);
		advance(300);
		rerender({ loading: false });
		advance(200);
		rerender({ loading: true });
		expect(result.current).toEqual({ blocking: true, visible: true });
		advance(2000);
		expect(result.current).toEqual({ blocking: true, visible: true });
		rerender({ loading: false });
		// The mark has long been whole: it goes as soon as loading ends.
		advance(0);
		expect(result.current).toEqual({ blocking: false, visible: false });
	});

	it("never shows when it starts not loading", () => {
		const { result } = setup(false);
		expect(result.current).toEqual({ blocking: false, visible: false });
		advance(5000);
		expect(result.current).toEqual({ blocking: false, visible: false });
	});
});

describe("LoadingArea", () => {
	it("without visible, draws the mark only after 300 ms", () => {
		render(<LoadingArea />);
		expect(screen.queryByRole("status")).toBeNull();
		advance(299);
		expect(screen.queryByRole("status")).toBeNull();
		advance(1);
		expect(
			screen.getByRole("status", { name: "Cargando" }),
		).toBeInTheDocument();
	});

	it("with visible, follows it", () => {
		const { rerender } = render(<LoadingArea visible={false} />);
		advance(1000);
		expect(screen.queryByRole("status")).toBeNull();
		rerender(<LoadingArea visible />);
		expect(
			screen.getByRole("status", { name: "Cargando" }),
		).toBeInTheDocument();
	});
});
