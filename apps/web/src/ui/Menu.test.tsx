import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Menu } from "./Menu";

describe("Menu", () => {
	function setup() {
		const edit = vi.fn();
		const del = vi.fn();
		render(
			<Menu
				trigger={<button type="button">Actions</button>}
				items={[
					{ label: "Edit", onSelect: edit },
					{ separator: true },
					{ label: "Delete", onSelect: del, tone: "danger" },
					{ label: "Off", onSelect: vi.fn(), disabled: true },
				]}
			/>,
		);
		return { edit, del };
	}

	it("opens with the keyboard and selects with Enter", async () => {
		const { edit } = setup();
		const user = userEvent.setup();
		await user.tab();
		await user.keyboard("{Enter}");
		expect(screen.getByRole("menu")).toBeInTheDocument();
		expect(screen.getAllByRole("menuitem")).toHaveLength(3);
		await user.keyboard("{Enter}");
		expect(edit).toHaveBeenCalledOnce();
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("navigates with arrows", async () => {
		const { del } = setup();
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "Actions" }));
		await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
		expect(del).toHaveBeenCalledOnce();
	});

	it("skips disabled items and wraps around", async () => {
		const { edit, del } = setup();
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "Actions" }));
		await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
		expect(edit).toHaveBeenCalledOnce();
		expect(del).not.toHaveBeenCalled();
	});

	it("closes on Escape", async () => {
		setup();
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "Actions" }));
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("marks disabled items", async () => {
		setup();
		await userEvent.click(screen.getByRole("button", { name: "Actions" }));
		expect(screen.getByRole("menuitem", { name: "Off" })).toHaveAttribute(
			"aria-disabled",
			"true",
		);
	});
});
