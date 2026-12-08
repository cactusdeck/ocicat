import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Field } from "./Field";
import { Textarea } from "./Textarea";

describe("Textarea", () => {
	it("types and forwards props", async () => {
		render(<Textarea aria-label="n" rows={4} />);
		const area = screen.getByLabelText("n");
		await userEvent.type(area, "hello{Enter}world");
		expect(area).toHaveValue("hello\nworld");
		expect(area).toHaveAttribute("rows", "4");
	});

	it("takes its label, hint and error from the surrounding Field like Input does", () => {
		render(
			<Field label="Notes" hint="Optional" error="Too long" required>
				<Textarea />
			</Field>,
		);
		const area = screen.getByLabelText(/Notes/);
		expect(area).toBeInstanceOf(HTMLTextAreaElement);
		expect(area).toBeRequired();
		expect(area).toHaveAttribute("aria-invalid", "true");
		expect(area).toHaveAccessibleDescription("Optional Too long");
	});

	it("reflects the invalid prop and can be disabled", () => {
		render(<Textarea aria-label="n" invalid disabled />);
		const area = screen.getByLabelText("n");
		expect(area).toHaveAttribute("aria-invalid", "true");
		expect(area).toBeDisabled();
	});
});
