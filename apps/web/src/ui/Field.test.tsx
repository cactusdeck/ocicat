import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Field } from "./Field";
import { Input } from "./Input";

describe("Field", () => {
	it("associates the label with the control", () => {
		render(
			<Field label="Email">
				<Input />
			</Field>,
		);
		expect(screen.getByLabelText("Email")).toBeInstanceOf(HTMLInputElement);
	});

	it("links hint and error with aria-describedby and flags aria-invalid", () => {
		render(
			<Field label="Email" hint="We never share it" error="Invalid email">
				<Input />
			</Field>,
		);
		const input = screen.getByLabelText("Email");
		expect(input).toHaveAttribute("aria-invalid", "true");
		expect(input).toHaveAccessibleDescription(
			"We never share it Invalid email",
		);
		expect(screen.getByText("Invalid email")).toHaveAttribute("id");
	});

	it("announces the error with role=alert", () => {
		render(
			<Field label="Email" error="Invalid email">
				<Input />
			</Field>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent("Invalid email");
	});

	it("is valid and undescribed without hint or error", () => {
		render(
			<Field label="Name">
				<Input />
			</Field>,
		);
		const input = screen.getByLabelText("Name");
		expect(input).not.toHaveAttribute("aria-invalid", "true");
		expect(input).not.toHaveAttribute("aria-describedby");
	});

	it("marks required", () => {
		render(
			<Field label="Name" required>
				<Input />
			</Field>,
		);
		expect(screen.getByLabelText(/Name/)).toBeRequired();
	});
});
