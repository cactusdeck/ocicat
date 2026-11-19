import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button, ButtonLink } from "./Button";

describe("Button", () => {
	it("renders a real button of type=button by default", () => {
		render(<Button>Save</Button>);
		const b = screen.getByRole("button", { name: "Save" });
		expect(b.tagName).toBe("BUTTON");
		expect(b).toHaveAttribute("type", "button");
	});

	it("ButtonLink is a link that looks like a button", () => {
		render(
			<ButtonLink href="/files/a.csv" download variant="primary">
				Download
			</ButtonLink>,
		);
		const a = screen.getByRole("link", { name: "Download" });
		expect(a).toHaveAttribute("href", "/files/a.csv");
		expect(a).toHaveAttribute("download", "");
		expect(a).toHaveAttribute("data-variant", "primary");
		expect(a).toHaveAttribute("data-size", "md");
	});

	it("allows type=submit", () => {
		render(<Button type="submit">Go</Button>);
		expect(screen.getByRole("button")).toHaveAttribute("type", "submit");
	});

	it("loading disables the button, sets aria-busy and swallows clicks", async () => {
		const onClick = vi.fn();
		render(
			<Button loading onClick={onClick}>
				Save
			</Button>,
		);
		const b = screen.getByRole("button", { name: /Save/ });
		expect(b).toBeDisabled();
		expect(b).toHaveAttribute("aria-busy", "true");
		await userEvent.click(b);
		expect(onClick).not.toHaveBeenCalled();
	});

	it("is operable with the keyboard", async () => {
		const onClick = vi.fn();
		render(<Button onClick={onClick}>Go</Button>);
		await userEvent.tab();
		expect(screen.getByRole("button")).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await userEvent.keyboard(" ");
		expect(onClick).toHaveBeenCalledTimes(2);
	});

	it.each(["primary", "secondary", "ghost", "danger"] as const)(
		"supports the %s variant",
		(variant) => {
			render(<Button variant={variant}>x</Button>);
			expect(screen.getByRole("button")).toHaveAttribute(
				"data-variant",
				variant,
			);
		},
	);

	it("supports sizes", () => {
		render(<Button size="sm">x</Button>);
		expect(screen.getByRole("button")).toHaveAttribute("data-size", "sm");
	});
});
