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
import { themedQueries } from "../testing/themedQueries";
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

/** The boot mark of index.html, `elapsed` ms into its animation (delay included). */
function bootMark(elapsed: number) {
	const root = document.createElement("div");
	root.id = "root";
	root.innerHTML = "<div data-boot><svg data-boot-mark></svg></div>";
	const mark = root.querySelector("[data-boot-mark]") as Element;
	Object.assign(mark, { getAnimations: () => [{ currentTime: elapsed }] });
	document.body.append(root);
	return () => root.remove();
}

describe("useDelayedLoader taking over from the boot mark", () => {
	it("already visible: shows at once and holds from when the boot mark appeared", () => {
		// The boot mark appeared at 300 ms and has been up 800 ms: 100 ms of the hold are left.
		const remove = bootMark(1100);
		const { result, rerender } = setup(true);
		remove();
		expect(result.current).toEqual({ blocking: true, visible: true });
		rerender({ loading: false });
		advance(99);
		expect(result.current).toEqual({ blocking: true, visible: true });
		advance(1);
		expect(result.current).toEqual({ blocking: false, visible: false });
	});

	it("not yet visible: waits only the rest of the delay", () => {
		const remove = bootMark(200);
		const { result } = setup(true);
		remove();
		expect(result.current.visible).toBe(false);
		advance(99);
		expect(result.current.visible).toBe(false);
		advance(1);
		expect(result.current).toEqual({ blocking: true, visible: true });
	});

	it("only the first wait is shortened", () => {
		const remove = bootMark(200);
		const { result, rerender } = setup(true);
		remove();
		rerender({ loading: false });
		advance(1000);
		rerender({ loading: true });
		advance(299);
		expect(result.current.visible).toBe(false);
		advance(1);
		expect(result.current.visible).toBe(true);
	});

	it("reads the clock of the installation's own animation when it is the one drawn", () => {
		const root = document.createElement("div");
		root.innerHTML =
			'<div data-boot><img data-boot-custom alt=""><svg data-boot-mark></svg></div>';
		// The CSS mark is hidden behind the image: it has no animation running.
		Object.assign(root.querySelector("[data-boot-mark]") as Element, {
			getAnimations: () => [],
		});
		Object.assign(root.querySelector("[data-boot-custom]") as Element, {
			getAnimations: () => [{ currentTime: 1100 }],
		});
		document.body.append(root);
		const { result } = setup(true);
		root.remove();
		expect(result.current).toEqual({ blocking: true, visible: true });
	});

	it("a loader that starts later ignores a boot mark that is no longer there", () => {
		const { result } = setup(true);
		advance(100);
		expect(result.current.visible).toBe(false);
	});
});

describe("LoadingArea", () => {
	it("without visible, draws the mark only after 300 ms", () => {
		render(<LoadingArea />, { wrapper: themedQueries().wrapper });
		expect(screen.queryByRole("status")).toBeNull();
		advance(299);
		expect(screen.queryByRole("status")).toBeNull();
		advance(1);
		expect(
			screen.getByRole("status", { name: "Cargando" }),
		).toBeInTheDocument();
	});

	it("with visible, follows it", () => {
		const { rerender } = render(<LoadingArea visible={false} />, {
			wrapper: themedQueries().wrapper,
		});
		advance(1000);
		expect(screen.queryByRole("status")).toBeNull();
		rerender(<LoadingArea visible />);
		expect(
			screen.getByRole("status", { name: "Cargando" }),
		).toBeInTheDocument();
	});
});
