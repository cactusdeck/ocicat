import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../i18n";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { Menu } from "./Menu";
import { useMenuDialog } from "./useMenuDialog";

describe("Menu", () => {
	function setup() {
		const edit = vi.fn();
		const del = vi.fn();
		render(
			<Menu
				trigger={<button type="button">Actions</button>}
				items={[
					{ id: "edit", label: "Edit", onSelect: edit },
					{ separator: true },
					{ id: "delete", label: "Delete", onSelect: del, tone: "danger" },
					{ id: "off", label: "Off", onSelect: vi.fn(), disabled: true },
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

	it("an item can be a link: a menuitem with its address, reached with the arrows", async () => {
		const user = userEvent.setup();
		render(
			<Menu
				trigger={<button type="button">Export</button>}
				items={[
					{ id: "json", label: "JSON", href: "/files/a.json", download: true },
					{ id: "csv", label: "CSV", href: "/files/a.csv", download: true },
				]}
			/>,
		);
		await user.click(screen.getByRole("button", { name: "Export" }));
		const items = screen.getAllByRole("menuitem");
		expect(items.map((i) => i.tagName)).toEqual(["A", "A"]);
		expect(items[0]).toHaveAttribute("href", "/files/a.json");
		expect(items[1]).toHaveAttribute("download", "");
		await user.keyboard("{ArrowDown}{ArrowDown}");
		await waitFor(() =>
			expect(screen.getByRole("menuitem", { name: "CSV" })).toHaveFocus(),
		);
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

function Row() {
	const dialog = useMenuDialog();
	return (
		<>
			<Menu
				trigger={<Button>Row actions</Button>}
				items={[{ id: "remove", label: "Remove", onSelect: dialog.openFrom }]}
			/>
			<Dialog {...dialog.dialogProps} title="Remove it?" />
		</>
	);
}

describe("Menu item opening a Dialog", () => {
	beforeAll(() => activateLocale("es"));

	it("returns focus to the menu trigger after Escape", async () => {
		render(<Row />);
		const user = userEvent.setup();
		const trigger = screen.getByRole("button", { name: "Row actions" });
		await user.click(trigger);
		await user.click(screen.getByRole("menuitem", { name: "Remove" }));
		expect(
			await screen.findByRole("dialog", { name: "Remove it?" }),
		).toBeInTheDocument();
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		await waitFor(() => expect(trigger).toHaveFocus());
	});

	it("also works when chosen with the keyboard", async () => {
		render(<Row />);
		const user = userEvent.setup();
		const trigger = screen.getByRole("button", { name: "Row actions" });
		await user.tab();
		await user.keyboard("{Enter}{Enter}");
		await screen.findByRole("dialog");
		await user.keyboard("{Escape}");
		await waitFor(() => expect(trigger).toHaveFocus());
	});
});
