import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect, useRef } from "react";
import { describe, expect, it } from "vitest";
import { useKeepRowFocus } from "./useKeepRowFocus";

/** A list of rows; each change of `order` drops the focus the way a browser does when a node is moved. */
function Probe({ order }: { order: string[] }) {
	const ref = useRef<HTMLUListElement>(null);
	// Declared before the hook, so it runs first in the same commit: after the DOM changed, before the hook.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs on every change of the order
	useLayoutEffect(() => {
		(document.activeElement as HTMLElement | null)?.blur();
	}, [order]);
	useKeepRowFocus(ref, order.join(","));
	return (
		<>
			<button type="button">elsewhere</button>
			<ul ref={ref}>
				{order.map((id) => (
					// biome-ignore lint/a11y/noNoninteractiveTabindex: the rows of the backlog are focusable too (sortable)
					<li key={id} data-task-id={id} tabIndex={0}>
						<a href="/x" data-task-link>
							{id}
						</a>
					</li>
				))}
			</ul>
		</>
	);
}

describe("useKeepRowFocus", () => {
	it("puts the focus back on the row it was on when the order changes and the browser dropped it", () => {
		const { rerender } = render(<Probe order={["a", "b", "c"]} />);
		const row = () => screen.getByText("b").closest("li") as HTMLElement;
		row().focus();
		rerender(<Probe order={["c", "a", "b"]} />);
		expect(document.activeElement).toBe(row());
	});

	it("puts it back on the link of the row when the link had it", () => {
		const { rerender } = render(<Probe order={["a", "b"]} />);
		screen.getByText("b").focus();
		rerender(<Probe order={["b", "a"]} />);
		expect(document.activeElement).toBe(screen.getByText("b"));
	});

	it("leaves the focus alone once the person went elsewhere", async () => {
		const user = userEvent.setup();
		const { rerender } = render(<Probe order={["a", "b"]} />);
		(screen.getByText("a").closest("li") as HTMLElement).focus();
		await user.click(screen.getByRole("button", { name: "elsewhere" }));
		rerender(<Probe order={["b", "a"]} />);
		expect(document.activeElement).toBe(document.body);
	});
});
