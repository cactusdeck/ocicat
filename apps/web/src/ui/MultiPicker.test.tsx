import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { MultiPicker } from "./MultiPicker";

const ITEMS = [
	{ id: "a", label: "Ana Pérez", hint: "ana@example.com" },
	{ id: "b", label: "Beto Ruiz" },
	{ id: "c", label: "Carla Gómez" },
];

function Harness({ initial = [] as string[] }) {
	const [selected, setSelected] = useState(initial);
	return (
		<>
			<MultiPicker
				items={ITEMS}
				selected={selected}
				onToggle={(id, on) =>
					setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)))
				}
				label="Asignados"
				filterPlaceholder="Buscar"
				emptyText="Nadie coincide"
			/>
			<output data-testid="selected">{selected.join(",")}</output>
		</>
	);
}

describe("MultiPicker", () => {
	it("opens a filterable list of checkboxes and toggles with Space", async () => {
		const user = userEvent.setup();
		render(<Harness />);
		await user.click(screen.getByRole("button", { name: /Asignados/ }));
		const popover = await screen.findByRole("dialog", { name: "Asignados" });
		expect(within(popover).getAllByRole("checkbox")).toHaveLength(3);

		await user.type(within(popover).getByRole("textbox"), "bet");
		const boxes = within(popover).getAllByRole("checkbox");
		expect(boxes).toHaveLength(1);
		expect(boxes[0]).toHaveAccessibleName("Beto Ruiz");

		// ArrowDown leaves the filter for the first match; Space toggles it.
		await user.keyboard("{ArrowDown}");
		expect(boxes[0]).toHaveFocus();
		await user.keyboard(" ");
		expect(screen.getByTestId("selected")).toHaveTextContent("b");
		expect(boxes[0]).toBeChecked();
		await user.keyboard(" ");
		expect(screen.getByTestId("selected")).toHaveTextContent("");
	});

	it("filters ignoring case and accents, and says when nothing matches", async () => {
		const user = userEvent.setup();
		render(<Harness />);
		await user.click(screen.getByRole("button", { name: /Asignados/ }));
		const popover = await screen.findByRole("dialog", { name: "Asignados" });
		await user.type(within(popover).getByRole("textbox"), "PEREZ");
		expect(within(popover).getAllByRole("checkbox")).toHaveLength(1);
		await user.clear(within(popover).getByRole("textbox"));
		await user.type(within(popover).getByRole("textbox"), "zzz");
		expect(within(popover).queryByRole("checkbox")).not.toBeInTheDocument();
		expect(within(popover).getByText("Nadie coincide")).toBeInTheDocument();
	});

	it("moves between rows with the arrow keys and closes with Escape, returning focus", async () => {
		const user = userEvent.setup();
		render(<Harness initial={["c"]} />);
		const trigger = screen.getByRole("button", { name: /Asignados/ });
		expect(trigger).toHaveTextContent("Carla Gómez");
		await user.click(trigger);
		const popover = await screen.findByRole("dialog", { name: "Asignados" });
		await user.keyboard("{ArrowDown}{ArrowDown}");
		const boxes = within(popover).getAllByRole("checkbox");
		expect(boxes[1]).toHaveFocus();
		await user.keyboard("{ArrowUp}{ArrowUp}");
		expect(within(popover).getByRole("textbox")).toHaveFocus();
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(trigger).toHaveFocus();
	});
});
