import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Input } from "./Input";

describe("Input", () => {
	it("types, forwards props and disables", async () => {
		render(<Input aria-label="n" placeholder="p" />);
		const i = screen.getByLabelText("n");
		await userEvent.type(i, "hello");
		expect(i).toHaveValue("hello");
	});
	it("reflects the invalid prop", () => {
		render(<Input aria-label="n" invalid />);
		expect(screen.getByLabelText("n")).toHaveAttribute("aria-invalid", "true");
	});
	it("can be disabled", () => {
		render(<Input aria-label="n" disabled />);
		expect(screen.getByLabelText("n")).toBeDisabled();
	});
});
