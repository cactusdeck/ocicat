import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../i18n";
import { Field } from "./Field";
import { Select } from "./Select";

beforeAll(() => activateLocale("es"));

const options = [
	{ value: "admin", label: "Admin" },
	{ value: "member", label: "Member" },
	{ value: "guest", label: "Guest" },
];

describe("Select", () => {
	it("shows the placeholder and the selected label", () => {
		const { rerender } = render(
			<Select
				aria-label="Role"
				options={options}
				value=""
				onValueChange={() => {}}
				placeholder="Pick"
			/>,
		);
		expect(screen.getByRole("combobox", { name: "Role" })).toHaveTextContent(
			"Pick",
		);
		rerender(
			<Select
				aria-label="Role"
				options={options}
				value="member"
				onValueChange={() => {}}
			/>,
		);
		expect(screen.getByRole("combobox")).toHaveTextContent("Member");
	});

	it("opens and chooses with the keyboard", async () => {
		const onValueChange = vi.fn();
		render(
			<Select
				aria-label="Role"
				options={options}
				value="admin"
				onValueChange={onValueChange}
			/>,
		);
		const user = userEvent.setup();
		await user.tab();
		await user.keyboard("{Enter}");
		expect(screen.getByRole("listbox")).toBeInTheDocument();
		await user.keyboard("{ArrowDown}{Enter}");
		expect(onValueChange).toHaveBeenCalledWith("member");
	});

	it("gets its label and error from Field", () => {
		render(
			<Field label="Role" error="Required">
				<Select options={options} value="" onValueChange={() => {}} />
			</Field>,
		);
		const c = screen.getByRole("combobox", { name: "Role" });
		expect(c).toHaveAttribute("aria-invalid", "true");
		expect(c).toHaveAccessibleDescription("Required");
	});
});
