import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { useRadioKeys } from "./useRadioKeys";

const VALUES = ["a", "b", "c", "d"] as const;

function Group() {
	const [value, setValue] = useState<(typeof VALUES)[number]>("b");
	const { group, onKeyDown } = useRadioKeys(VALUES, value, setValue);
	return (
		<>
			<div
				ref={group}
				role="radiogroup"
				aria-label="Opciones"
				tabIndex={-1}
				onKeyDown={onKeyDown}
			>
				{VALUES.map((v) => (
					// biome-ignore lint/a11y/useSemanticElements: a radiogroup with roving tabindex, as in the pickers
					<button
						key={v}
						type="button"
						role="radio"
						aria-checked={v === value}
						tabIndex={v === value ? 0 : -1}
					>
						{v}
					</button>
				))}
			</div>
			<output data-testid="value">{value}</output>
		</>
	);
}

describe("useRadioKeys", () => {
	it("moves with the arrows, wrapping, and focus follows", async () => {
		const user = userEvent.setup();
		render(<Group />);
		screen.getByRole("radio", { name: "b" }).focus();
		await user.keyboard("{ArrowRight}");
		expect(screen.getByTestId("value")).toHaveTextContent("c");
		expect(screen.getByRole("radio", { name: "c" })).toHaveFocus();
		await user.keyboard("{ArrowDown}{ArrowDown}");
		expect(screen.getByTestId("value")).toHaveTextContent("a");
		await user.keyboard("{ArrowLeft}");
		expect(screen.getByTestId("value")).toHaveTextContent("d");
	});

	it("Home and End go to the first and the last", async () => {
		const user = userEvent.setup();
		render(<Group />);
		screen.getByRole("radio", { name: "b" }).focus();
		await user.keyboard("{End}");
		expect(screen.getByTestId("value")).toHaveTextContent("d");
		expect(screen.getByRole("radio", { name: "d" })).toHaveFocus();
		await user.keyboard("{Home}");
		expect(screen.getByTestId("value")).toHaveTextContent("a");
		expect(screen.getByRole("radio", { name: "a" })).toHaveFocus();
	});

	it("leaves arrows and Home/End with Alt, Ctrl, Meta or Shift to the browser", () => {
		render(<Group />);
		const current = screen.getByRole("radio", { name: "b" });
		for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
			for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) {
				const notPrevented = fireEvent.keyDown(current, {
					key,
					[modifier]: true,
				});
				// Not handled: the default action (history navigation, text selection...) stays.
				expect(notPrevented).toBe(true);
			}
		}
		expect(screen.getByTestId("value")).toHaveTextContent("b");
	});
});
