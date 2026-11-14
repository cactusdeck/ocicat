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

function Harness({
	initial = [] as string[],
	max,
}: {
	initial?: string[];
	max?: number;
}) {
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
				max={max}
				maxText={max === undefined ? undefined : `Máximo ${max}`}
			/>
			<output data-testid="selected">{selected.join(",")}</output>
		</>
	);
}

describe("MultiPicker", () => {
	it("names the empty trigger once, not 'Asignados: Asignados'", () => {
		render(<Harness />);
		expect(
			screen.getByRole("button", { name: "Asignados" }),
		).toBeInTheDocument();
	});

	it("keeps the label in the name when something is picked", () => {
		render(<Harness initial={["a"]} />);
		expect(
			screen.getByRole("button", { name: /^Asignados:\s*Ana Pérez$/ }),
		).toBeInTheDocument();
	});

	it("stops at max: unchecked rows are disabled, checked ones can still be removed, and it says why", async () => {
		const user = userEvent.setup();
		render(<Harness initial={["a", "b"]} max={2} />);
		await user.click(screen.getByRole("button", { name: /Asignados/ }));
		const popover = await screen.findByRole("dialog", { name: "Asignados" });
		const [ana, beto, carla] = within(popover).getAllByRole("checkbox");
		expect(carla).toBeDisabled();
		expect(ana).toBeEnabled();
		expect(beto).toBeEnabled();
		expect(within(popover).getByText("Máximo 2")).toBeInTheDocument();
		await user.click(beto as HTMLElement);
		expect(carla).toBeEnabled();
		expect(within(popover).queryByText("Máximo 2")).not.toBeInTheDocument();
	});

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
	it("arrow keys skip the disabled rows once the limit is reached", async () => {
		const user = userEvent.setup();
		const many = Array.from({ length: 40 }, (_, i) => ({
			id: `i${i}`,
			label: `Persona ${i}`,
		}));
		// 20 picked (the even ones) at a limit of 20: every odd row is disabled.
		const picked = many.filter((_, i) => i % 2 === 0).map((x) => x.id);
		render(
			<MultiPicker
				items={many}
				selected={picked}
				onToggle={() => {}}
				label="Asignados"
				filterPlaceholder="Buscar"
				emptyText="Nadie coincide"
				max={20}
			/>,
		);
		await user.click(screen.getByRole("button", { name: /Asignados/ }));
		const popover = await screen.findByRole("dialog", { name: "Asignados" });
		const boxes = within(popover).getAllByRole("checkbox");
		await user.keyboard("{ArrowDown}");
		expect(boxes[0]).toHaveFocus();
		await user.keyboard("{ArrowDown}");
		expect(boxes[2]).toHaveFocus();
		await user.keyboard("{ArrowDown}{ArrowUp}");
		expect(boxes[2]).toHaveFocus();
		await user.keyboard("{ArrowUp}{ArrowUp}");
		expect(within(popover).getByRole("textbox")).toHaveFocus();
	});
});
